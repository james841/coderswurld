import type { ReceiptData } from "./Receipt";
import Dexie, { type Table } from "dexie";

import { fetchWithTimeout } from "@/lib/net";
import type { CatalogProduct, CatalogStock, SyncResponse } from "@/lib/pos";

/**
 * The till's local catalogue — IndexedDB, via Dexie.
 *
 * This is the thing that makes product load feel instant: the cashier's whole
 * catalogue lives on the device, so typing a name filters an in-memory list
 * with no network in the loop. The server is consulted only to learn what
 * changed (see runSync), which in steady state is nothing.
 *
 * WHY THE DB IS BUILT LAZILY
 * --------------------------
 * This module is bundled for the browser but, like every "use client" module,
 * is also evaluated on the server during the initial render. `new Dexie()` must
 * not run there — there is no IndexedDB. So the class is only *defined* at module
 * scope and the instance is constructed on first use inside the browser, keyed
 * by org+branch so two shops signed in on one machine never share a catalogue.
 */

export type StoredProduct = CatalogProduct;

export interface StoredStock {
  productId: string;
  quantity: number;
}

interface StoredMeta {
  key: string;
  value: string;
}

/** A sale made while offline, waiting to be replayed. Body is the POST payload. */
/**
 * A product added on this till while the internet was off. It goes into the
 * till's own list at once (so it can be sold straight away) and waits here
 * until it can be sent. It is sent before any sale, so sales that include it
 * find it on the server.
 */
export interface NewProductRow {
  /** The id the till gave it. The server keeps the same id. */
  id: string;
  /** What the till shows and sells. */
  product: StoredProduct;
  /** What is sent to the server (the same fields as the Add product form). */
  input: Record<string, unknown>;
  openingStock: number;
  createdAt: number;
  /** Refused by the server (a barcode already in use, for example). Kept and shown. */
  stuck?: string;
}

/** A product id made on this computer, in the same style as the server's ids. */
export function newProductId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  let out = "c";
  for (const b of bytes) out += (b % 36).toString(36);
  return out + Date.now().toString(36).slice(-5);
}

/** Add a product made offline: into the till's list now, and onto the waiting list. */
export async function addOfflineProduct(db: PosDexie, row: NewProductRow): Promise<void> {
  await db.transaction("rw", db.products, db.stock, db.newProducts, async () => {
    await db.newProducts.put(row);
    await db.products.put(row.product);
    await db.stock.put({ productId: row.id, quantity: row.openingStock });
  });
}

/** Products made offline still waiting (not counting refused ones). */
export async function listNewProducts(db: PosDexie): Promise<NewProductRow[]> {
  return (await db.newProducts.orderBy("createdAt").toArray()).filter((p) => !p.stuck);
}

export async function stuckNewProducts(db: PosDexie): Promise<NewProductRow[]> {
  return (await db.newProducts.toArray()).filter((p) => Boolean(p.stuck));
}

export async function dropNewProduct(db: PosDexie, id: string): Promise<void> {
  await db.newProducts.delete(id);
}

export async function markNewProductStuck(db: PosDexie, id: string, reason: string): Promise<void> {
  await db.newProducts.update(id, { stuck: reason });
}

/**
 * Goods received from a supplier, recorded on this till with no internet.
 * The stock goes up on this computer at once; the delivery is sent (after any
 * new products, before any sales) when the internet is back, in the name of
 * whoever recorded it.
 */
export interface PendingPurchase {
  /** The id the till gave it. The server keeps the same id. */
  id: string;
  /** Exactly what POST /api/purchases takes. */
  payload: Record<string, unknown>;
  /** Pieces it adds, per product. */
  units: Record<string, number>;
  /** For the till's notes: supplier, how many lines, total. */
  summary: { supplier: string; lines: number; totalKobo: number };
  createdAt: number;
  /** Refused by the server. Kept and shown, never dropped. */
  stuck?: string;
}

export async function addPendingPurchase(db: PosDexie, row: PendingPurchase): Promise<void> {
  await db.transaction("rw", db.purchases, db.stock, async () => {
    await db.purchases.put(row);
    for (const [productId, n] of Object.entries(row.units)) {
      const cur = (await db.stock.get(productId))?.quantity ?? 0;
      await db.stock.put({ productId, quantity: Math.round((cur + n) * 1000) / 1000 });
    }
  });
}

export async function listPendingPurchases(db: PosDexie): Promise<PendingPurchase[]> {
  return (await db.purchases.orderBy("createdAt").toArray()).filter((p) => !p.stuck);
}

export async function stuckPurchases(db: PosDexie): Promise<PendingPurchase[]> {
  return (await db.purchases.toArray()).filter((p) => Boolean(p.stuck));
}

export async function dropPendingPurchase(db: PosDexie, id: string): Promise<void> {
  await db.purchases.delete(id);
}

export async function markPurchaseStuck(db: PosDexie, id: string, reason: string): Promise<void> {
  await db.purchases.update(id, { stuck: reason });
}

export interface QueuedSale {
  localId: string;
  body: string;
  createdAt: number;
  /**
   * Set when the server refused this sale for a reason a retry won't fix
   * (a permission, a missing customer). The sale is KEPT on the device, never
   * thrown away: real money was taken. It is shown to the cashier and can be
   * retried after a manager fixes the cause.
   */
  stuck?: string;
  /**
   * Pieces this sale took off the shelf, per product. The till lowers its own
   * stock at once; this lets it keep them lowered when newer figures arrive
   * from the server before the sale itself has been sent.
   */
  units?: Record<string, number>;
}

/**
 * A sale made on this device, kept so it can be looked at offline (the Offline
 * view). A summary, not the full record: the server has that.
 */
export interface RecentSale {
  localId: string;
  soldAt: string;
  /** null until the server has given it a number (made offline, not sent yet). */
  receiptNo: string | null;
  cashierName: string;
  totalKobo: number;
  paidKobo: number;
  balanceKobo: number;
  paymentMethod: string;
  items: { name: string; quantity: number; unit: string; lineTotalKobo: number }[];
  /** Still waiting to reach the server. */
  offline: boolean;
  /** Who made the sale (older records only have the name). */
  cashierId?: string;
  /** The whole receipt, so it can be opened again on this till, even offline. */
  receipt?: ReceiptData;
  /** When the receipt was first printed on this till. Cashiers print once. */
  printedAt?: string | null;
  /** How many times it has been printed here. */
  printCount?: number;
  /** Returned by an admin or manager: goods back in stock, no longer a sale. */
  returnedAt?: string | null;
  returnedBy?: string | null;
  /** Some items handed back: money taken off this receipt so far. */
  partReturnedKobo?: number;
}

/** How many recent sales each device keeps. */
const RECENT_KEEP = 500;

export class PosDexie extends Dexie {
  products!: Table<StoredProduct, string>;
  stock!: Table<StoredStock, string>;
  meta!: Table<StoredMeta, string>;
  queue!: Table<QueuedSale, string>;
  newProducts!: Table<NewProductRow, string>;
  purchases!: Table<PendingPurchase, string>;
  recent!: Table<RecentSale, string>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({
      // Indexed on the fields the till searches by. barcode is sparse (nulls are
      // simply absent from the index), which is exactly what we want — a scan
      // looks up a present barcode, nothing else.
      products: "id, barcode, sku, name, categoryId",
      stock: "productId",
      meta: "key",
      queue: "localId, createdAt",
    });
    // v2: sales made on this device, for the Offline view.
    this.version(2).stores({
      products: "id, barcode, sku, name, categoryId",
      stock: "productId",
      meta: "key",
      queue: "localId, createdAt",
      recent: "localId, soldAt",
    });
    // v3: products added on this till with no internet, waiting to be sent.
    this.version(3).stores({
      products: "id, barcode, sku, name, categoryId",
      stock: "productId",
      meta: "key",
      queue: "localId, createdAt",
      recent: "localId, soldAt",
      newProducts: "id, createdAt",
    });
    // v4: deliveries recorded on this till with no internet, waiting to be sent.
    this.version(4).stores({
      products: "id, barcode, sku, name, categoryId",
      stock: "productId",
      meta: "key",
      queue: "localId, createdAt",
      recent: "localId, soldAt",
      newProducts: "id, createdAt",
      purchases: "id, createdAt",
    });
  }
}

/** Open a saved till database by its full name (the Offline view does this). */
export function openPosDbByName(name: string): PosDexie {
  return new PosDexie(name);
}

/** Keep a short record of a sale made on this device. Never throws. */
export async function rememberSale(db: PosDexie, sale: RecentSale): Promise<void> {
  try {
    await db.recent.put(sale);
    const count = await db.recent.count();
    if (count > RECENT_KEEP) {
      const oldest = await db.recent.orderBy("soldAt").limit(count - RECENT_KEEP).primaryKeys();
      await db.recent.bulkDelete(oldest);
    }
  } catch {
    // Storage full or blocked: the sale itself is unaffected.
  }
}

/** An offline sale reached the server: give it its real receipt number. */
export async function markSaleSent(db: PosDexie, localId: string, receiptNo: string): Promise<void> {
  try {
    const row = await db.recent.get(localId);
    await db.recent.update(localId, {
      receiptNo,
      offline: false,
      ...(row?.receipt ? { receipt: { ...row.receipt, receiptNo, offline: false } } : {}),
    });
  } catch {
    /* not kept here, nothing to update */
  }
}

/** This till's sales, newest first. Empty if storage is blocked. */
export async function listRecent(db: PosDexie): Promise<RecentSale[]> {
  try {
    return await db.recent.orderBy("soldAt").reverse().limit(RECENT_KEEP).toArray();
  } catch {
    return [];
  }
}

/** Mark sales on this till as returned (from a sync or a return made here). */
export async function applyReturned(
  db: PosDexie,
  rows: { localId: string; at: string | null; by: string | null }[],
): Promise<void> {
  try {
    for (const r of rows) {
      const row = await db.recent.get(r.localId);
      if (row && !row.returnedAt) {
        await db.recent.update(r.localId, { returnedAt: r.at ?? new Date().toISOString(), returnedBy: r.by });
      }
    }
  } catch {
    // Storage blocked: the list just won't hide it until next time.
  }
}

/** Some items on these sales were handed back: show the new totals. */
export async function applyAdjusted(
  db: PosDexie,
  rows: { localId: string; totalKobo: number; returnedKobo: number }[],
): Promise<void> {
  try {
    for (const r of rows) {
      const row = await db.recent.get(r.localId);
      if (row && (row.partReturnedKobo ?? 0) !== r.returnedKobo) {
        await db.recent.update(r.localId, { totalKobo: r.totalKobo, partReturnedKobo: r.returnedKobo });
      }
    }
  } catch {
    // Storage blocked: the old total stays until next time.
  }
}

/** Note that a receipt was printed. Returns the updated record. */
export async function markPrinted(db: PosDexie, localId: string): Promise<RecentSale | undefined> {
  try {
    const row = await db.recent.get(localId);
    if (!row) return undefined;
    const next = {
      printedAt: row.printedAt ?? new Date().toISOString(),
      printCount: (row.printCount ?? 0) + 1,
    };
    await db.recent.update(localId, next);
    return { ...row, ...next };
  } catch {
    return undefined;
  }
}

let instance: PosDexie | null = null;
let instanceName = "";

export function getPosDb(orgId: string, branchId: string): PosDexie {
  if (typeof indexedDB === "undefined") {
    throw new Error("This device has no offline storage, so the till can't run here.");
  }
  const name = `cw-pos:${orgId}:${branchId}`;
  if (!instance || instanceName !== name) {
    instance = new PosDexie(name);
    instanceName = name;
  }
  return instance;
}

// ─────────────────────────────────────────────────────────────────────────────
// Device identity
// ─────────────────────────────────────────────────────────────────────────────

const DEVICE_KEY = "cw.pos.deviceId";

/** A stable per-browser id, minted once and kept in localStorage. */
export function getDeviceId(): string {
  if (typeof localStorage === "undefined") return "server";
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id =
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

/** A short, human-ish platform label for the devices list in the back office. */
export function devicePlatform(): string {
  if (typeof navigator === "undefined") return "";
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return "Android";
  if (/iPhone|iPad|iPod/i.test(ua)) return "iOS";
  if (/Windows/i.test(ua)) return "Windows";
  if (/Macintosh|Mac OS/i.test(ua)) return "macOS";
  if (/Linux/i.test(ua)) return "Linux";
  return "Web";
}

// ─────────────────────────────────────────────────────────────────────────────
// Sync
// ─────────────────────────────────────────────────────────────────────────────

/** Bump when what a saved product means changes, to force one full download. */
const CATALOG_SHAPE = "2-packs-and-lots";

async function readCursors(
  db: PosDexie,
): Promise<{ catalogVersion: number; stockSince: string | null }> {
  const [version, stockSince, shape] = await Promise.all([
    db.meta.get("catalogVersion"),
    db.meta.get("stockSince"),
    db.meta.get("shape"),
  ]);
  // A copy saved in an older shape (before packs and wholesale lots) is
  // downloaded again in full, so no till keeps selling at the old prices.
  const current = shape?.value === CATALOG_SHAPE;
  return {
    catalogVersion: version && current ? Number(version.value) || 0 : 0,
    stockSince: stockSince?.value ?? null,
  };
}

export interface SyncOutcome {
  catalogVersion: number;
  changed: number;
  stockChanged: number;
  full: boolean;
}

/**
 * Pull whatever has changed and fold it into the local catalogue.
 *
 * A full response replaces the product table (the client was starting fresh, or
 * had drifted); a delta applies upserts and removes anything that came back
 * deactivated. Stock is folded in the same transaction so the till never shows
 * a product at a quantity from one sync and a price from another.
 */
export async function runSync(
  db: PosDexie,
  deviceId: string,
  pendingCount: number,
  onProgress?: (done: number, total: number) => void,
  /** A back-office computer's read-only copy, not a till. */
  viewOnly = false,
): Promise<SyncOutcome> {
  const cursors = await readCursors(db);
  const base = new URLSearchParams();
  if (viewOnly) base.set("view", "1");
  base.set("since", String(cursors.catalogVersion));
  if (cursors.stockSince) base.set("stockSince", cursors.stockSince);
  base.set("device", deviceId);
  base.set("pending", String(pendingCount));
  const platform = devicePlatform();
  if (platform) base.set("platform", platform);

  // A big catalogue arrives in pages (about 2,500 products each). Keep asking
  // until the server says there is no more. The cursors from the FIRST page
  // are the ones saved: anything that changed while paging gets a newer
  // version or time, so the next sync picks it up.
  let first: SyncResponse | null = null;
  let after: string | null = null;
  let stockAfter: string | null = null;
  let productsDone = false;
  let stockDone = false;
  let changed = 0;
  let stockChanged = 0;
  let total = 0;
  // Sales made here but not yet on the server: keep their pieces off the count.
  const owed = await pendingUnits(db);

  for (let page = 0; page < 1000; page++) {
    const params = new URLSearchParams(base);
    if (after) params.set("after", after);
    if (stockAfter) params.set("stockAfter", stockAfter);
    if (productsDone) params.set("productsDone", "1");
    if (stockDone) params.set("stockDone", "1");

    // 20 seconds per page: plenty on a working line, and a stuck one is
    // cancelled instead of holding a connection for minutes.
    const res = await fetchWithTimeout(`/api/pos/sync?${params.toString()}`, { cache: "no-store" }, 20000);
    if (!res.ok) {
      throw new Error(`Sync failed (${res.status})`);
    }
    const data = (await res.json()) as SyncResponse;
    if (data.returned?.length) await applyReturned(db, data.returned);
    if (data.adjusted?.length) await applyAdjusted(db, data.adjusted);
    if (!first) {
      first = data;
      total = data.total ?? data.upserts.length;
    }

    const deactivated = data.upserts.filter((p) => !p.isActive).map((p) => p.id);
    const active = data.upserts.filter((p) => p.isActive);
    const isFirst = page === 0;

    await db.transaction("rw", db.products, db.stock, async () => {
      if (isFirst && data.full) await db.products.clear();
      if (active.length) await db.products.bulkPut(active);
      if (deactivated.length) await db.products.bulkDelete(deactivated);

      if (isFirst && data.stockFull) await db.stock.clear();
      if (data.stock.length) {
        await db.stock.bulkPut(
          data.stock.map((s) => ({
            productId: s.p,
            quantity: Math.round((s.q - (owed.get(s.p) ?? 0)) * 1000) / 1000,
          })),
        );
      }
    });

    // A full refresh empties the list: put back products made here that the
    // server doesn't have yet, with their stock less what has been sold of them.
    if (isFirst && (data.full || data.stockFull)) {
      const waiting = await db.newProducts.toArray();
      if (waiting.length) {
        await db.transaction("rw", db.products, db.stock, async () => {
          for (const w of waiting) {
            if (data.full) await db.products.put(w.product);
            if (data.stockFull) {
              await db.stock.put({
                productId: w.id,
                quantity: Math.round((w.openingStock - (owed.get(w.id) ?? 0)) * 1000) / 1000,
              });
            }
          }
        });
      }
    }

    changed += data.upserts.length;
    stockChanged += data.stock.length;
    if (total > 2500) onProgress?.(changed, total);

    if (!data.more) break;
    after = data.nextAfter ?? after;
    stockAfter = data.nextStockAfter ?? stockAfter;
    productsDone = productsDone || data.productsDone;
    stockDone = stockDone || data.stockDone;
  }

  // Only now, with every page stored, move the cursors forward. If the
  // download stops halfway (network drop), the next sync starts it again.
  await db.meta.bulkPut([
    { key: "catalogVersion", value: String(first!.catalogVersion) },
    { key: "stockSince", value: first!.serverTime },
    { key: "syncedAt", value: new Date().toISOString() },
    { key: "shape", value: CATALOG_SHAPE },
  ]);

  return {
    catalogVersion: first!.catalogVersion,
    changed,
    stockChanged,
    full: first!.full,
  };
}

export async function loadCatalog(
  db: PosDexie,
): Promise<{ products: StoredProduct[]; stock: Map<string, number> }> {
  const [products, stockRows] = await Promise.all([db.products.toArray(), db.stock.toArray()]);
  const stock = new Map<string, number>();
  for (const row of stockRows) stock.set(row.productId, row.quantity);
  return { products, stock };
}

/** Fold a sale's authoritative post-sale quantities back into the local store. */
export async function applyStockDeltas(db: PosDexie, stock: CatalogStock[]): Promise<void> {
  if (!stock.length) return;
  await db.stock.bulkPut(stock.map((s) => ({ productId: s.p, quantity: s.q })));
}

// ─────────────────────────────────────────────────────────────────────────────
// Offline queue — a safety net; the full replay engine lands with the PWA work
// ─────────────────────────────────────────────────────────────────────────────

export async function enqueueSale(
  db: PosDexie,
  localId: string,
  body: string,
  units?: Record<string, number>,
): Promise<void> {
  await db.queue.put({ localId, body, createdAt: Date.now(), ...(units ? { units } : {}) });
}

/**
 * Pieces still owed by sales made on this computer that the server hasn't
 * recorded yet (waiting or stuck), per product, less deliveries received here
 * that it hasn't recorded yet. Stuck sales count too: the
 * goods left the shelf even if the server hasn't accepted the sale.
 */
export async function pendingUnits(db: PosDexie): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const q of await db.queue.toArray()) {
    for (const [p, n] of Object.entries(q.units ?? {})) {
      if (Number.isFinite(n)) out.set(p, Math.round(((out.get(p) ?? 0) + n) * 1000) / 1000);
    }
  }
  // Deliveries recorded here but not yet sent add stock: they count the other way.
  for (const d of await db.purchases.toArray()) {
    for (const [p, n] of Object.entries(d.units ?? {})) {
      if (Number.isFinite(n)) out.set(p, Math.round(((out.get(p) ?? 0) - n) * 1000) / 1000);
    }
  }
  return out;
}

/**
 * Save stock figures that came from the server, less what this computer's
 * unsent sales took. So the count on this computer always matches the shelf,
 * even before those sales reach the server. Returns the figures saved.
 */
export async function applyServerStock(db: PosDexie, stock: CatalogStock[]): Promise<CatalogStock[]> {
  if (!stock.length) return [];
  const owed = await pendingUnits(db);
  const shown = stock.map((s) => ({ p: s.p, q: Math.round((s.q - (owed.get(s.p) ?? 0)) * 1000) / 1000 }));
  await db.stock.bulkPut(shown.map((s) => ({ productId: s.p, quantity: s.q })));
  return shown;
}

/** Sales still waiting to be sent (not counting stuck ones). */
export async function queueCount(db: PosDexie): Promise<number> {
  return db.queue.filter((q) => !q.stuck).count();
}

/** Waiting sales, oldest first. Stuck ones are left out until retried. */
export async function listQueued(db: PosDexie): Promise<QueuedSale[]> {
  return (await db.queue.orderBy("createdAt").toArray()).filter((q) => !q.stuck);
}

export async function listStuck(db: PosDexie): Promise<QueuedSale[]> {
  return (await db.queue.orderBy("createdAt").toArray()).filter((q) => Boolean(q.stuck));
}

export async function markStuck(db: PosDexie, localId: string, reason: string): Promise<void> {
  await db.queue.update(localId, { stuck: reason });
}

/** Put every stuck sale back in line to be sent. */
export async function retryStuck(db: PosDexie): Promise<void> {
  const stuck = await listStuck(db);
  await Promise.all(stuck.map((q) => db.queue.update(q.localId, { stuck: undefined })));
}

export async function dropQueued(db: PosDexie, localId: string): Promise<void> {
  await db.queue.delete(localId);
}
