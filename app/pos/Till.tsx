"use client";

import {
  clearActive,
  forgetPerson,
  getPerson,
  listPeople,
  lockTill,
  readActive,
  refreshPerson,
  setActive,
  type OfflineProfile,
  type StoredPerson,
} from "@/lib/offlineTill";
import LockScreen from "./LockScreen";
import { fetchWithTimeout, netRecentlyFailed } from "@/lib/net";
import { isNewPrice } from "@/lib/priceChanges";
import { stockBreakdownText } from "@/lib/stockUnits";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ChangeConfirm, confirmAction } from "@/components/ChangeConfirm";
import { type ReceiptDesign, type ReceiptWidth } from "@/lib/receiptDesign";
import { InstallAppButton } from "@/components/InstallAppButton";
import { useRouter } from "next/navigation";
import {
  Ban,
  ChevronLeft,
  ChevronRight,
  Keyboard,
  ReceiptText,
  RotateCcw,
  Users,
  LogOut,
  Lock,
  PackagePlus,
  Menu,
  ChevronDown,
  Truck,
  Minus,
  Moon,
  Sun,
  PauseCircle,
  Plus,
  RefreshCw,
  ScanLine,
  Search,
  ShoppingCart,
  Trash2,
  UserRound,
  WifiOff,
  X,
} from "lucide-react";

import {
  computeTotals,
  sellOption,
  sellOptions,
  sellUnitLabel,
  sellUnitName,
  sellUnitTitle,
  extraUnitsOf,
  isSellUnit,
  type BuiltinSellUnit,
  type SellUnit,
  type PriceType,
  type SaleResult,
} from "@/lib/pos";
import { formatNaira } from "@/lib/money";
import type { PriceMode } from "@/lib/constants";

import {
  applyStockDeltas,
  applyServerStock,
  addOfflineProduct,
  dropNewProduct,
  addPendingPurchase,
  dropPendingPurchase,
  listPendingPurchases,
  markPurchaseStuck,
  stuckPurchases,
  type PendingPurchase,
  listNewProducts,
  markNewProductStuck,
  newProductId,
  stuckNewProducts,
  type NewProductRow,
  dropQueued,
  enqueueSale,
  getDeviceId,
  getPosDb,
  listQueued,
  listRecent,
  listStuck,
  loadCatalog,
  applyReturned,
  markPrinted,
  markSaleSent,
  markStuck,
  queueCount,
  rememberSale,
  retryStuck,
  runSync,
  type QueuedSale,
  type RecentSale,
  type StoredProduct,
} from "./catalog";

/** The short record of a sale this device keeps for the Offline view. */
function summarise(localId: string, r: ReceiptData, offline: boolean, cashierId: string): RecentSale {
  return {
    localId,
    cashierId,
    receipt: r,
    printedAt: null,
    printCount: 0,
    soldAt: r.soldAt,
    receiptNo: r.receiptNo,
    cashierName: r.cashierName,
    totalKobo: r.totalKobo,
    paidKobo: r.paidKobo,
    balanceKobo: r.balanceKobo,
    paymentMethod: r.paymentMethod,
    items: r.items.map((i) => ({ name: i.name, quantity: i.quantity, unit: i.unit, lineTotalKobo: i.lineTotalKobo })),
    offline,
  };
}

/** The server said 401: the sign-in has expired. Saved sales wait for the next one. */
class SignInNeeded extends Error {}
import PayDialog, { type PayPayload } from "./PayDialog";
import NewProductSheet, { type NewProductInput } from "./NewProductSheet";
import {
  NewPurchaseClient,
  type PickProduct,
  type PurchasePayload,
  type PurchaseSaveResult,
} from "../(app)/purchases/new/NewPurchaseClient";
import Receipt, { type ReceiptData } from "./Receipt";

// ─────────────────────────────────────────────────────────────────────────────
// The shape the server hands the till on boot (see app/pos/page.tsx)
// ─────────────────────────────────────────────────────────────────────────────

export interface PosBootstrap {
  org: {
    id: string;
    name: string;
    currency: string;
    timezone: string;
    catalogVersion: number;
    logoUrl: string | null;
    phone: string | null;
    address: string | null;
  };
  branch: { id: string; name: string; code: string };
  cashier: { id: string; name: string; department: "SUPERMARKET" | "PHARMACY" | null };
  permissions: {
    discount: boolean;
    creditSale: boolean;
    priceOverride: boolean;
    reprint: boolean;
    /** Admins and managers: return a receipt (goods back in stock). */
    returnSale?: boolean;
    /** Add a new product from the till, with or without internet. */
    createProduct?: boolean;
    /** See and enter cost prices. */
    seeCost?: boolean;
    /** Record goods received from a supplier, with or without internet. */
    receiveGoods?: boolean;
    /** Pay the supplier while receiving. */
    payPurchase?: boolean;
  };
  categories: { id: string; name: string; color: string | null }[];
  /** Suppliers, for recording deliveries on the till. Missing on tills saved before this. */
  suppliers?: { id: string; name: string }[];
  /** This person's offline pass, renewed on each online open (see lib/offlinePass.ts). */
  offline?: OfflineProfile | null;
  settings: {
    /** Supermarket and pharmacy kept apart. Missing on tills saved before this. */
    departmentsEnabled?: boolean;
    autoWholesale: boolean;
    allowNegativeStock: boolean;
    defaultPriceMode: PriceMode;
    requireCustomerForCredit: boolean;
    vatEnabled: boolean;
    vatBasisPoints: number;
    vatInclusive: boolean;
    receiptWidth: ReceiptWidth;
    receiptHeader: string | null;
    receiptFooter: string;
    receiptShowLogo: boolean;
    receiptShowCashier: boolean;
    receiptAutoPrint: boolean;
    receiptDesign: ReceiptDesign;
  };
}

interface CartLine {
  /** productId + how it's sold, so one product can sit on up to three lines: units, wholesale lots, packs. */
  key: string;
  product: StoredProduct;
  /** How many of the sell unit: 10 here with WHOLESALE means ten wholesale lots. */
  quantity: number;
  discountKobo: number;
  /** Left on baskets saved by the old till. */
  priceMode?: PriceMode;
  /** UNIT, a WHOLESALE lot or a PACK. Missing on older baskets: units. */
  sellUnit?: SellUnit;
}

function lineKey(productId: string, unit: SellUnit): string {
  return `${productId}:${unit}`;
}

/** The till's old two price modes, as sell units. */
function toSellUnit(mode: SellUnit | PriceMode | undefined): SellUnit {
  if (mode === "WHOLESALE" || mode === "PACK" || mode === "ROLL" || mode === "CARTON") return mode;
  if (typeof mode === "string" && isSellUnit(mode)) return mode;
  return "UNIT";
}


type Tone = { chip: string; on: string; bar: string; cell: string; dot: string };
/** The shop's own units take turns between these two colours. */
const OWN_TONES: Tone[] = [
  {
    chip: "border-warn-200 bg-warn-50 text-warn-700 hover:border-warn-500 hover:bg-warn-100",
    on: "bg-warn-700 text-white",
    bar: "border-l-warn-500",
    cell: "bg-warn-50/70 hover:bg-warn-100",
    dot: "bg-warn-500",
  },
  {
    chip: "border-sell-100 bg-sell-50 text-sell-700 hover:border-sell-600 hover:bg-sell-100",
    on: "bg-sell-700 text-white",
    bar: "border-l-sell-500",
    cell: "bg-sell-50/70 hover:bg-sell-100",
    dot: "bg-sell-500",
  },
];
function unitTone(sellUnit: SellUnit, product?: { extraUnits?: unknown }): Tone {
  if (sellUnit.startsWith("X:")) {
    const i = product ? extraUnitsOf(product).findIndex((u) => `X:${u.id}` === sellUnit) : 0;
    return OWN_TONES[Math.max(0, i) % OWN_TONES.length];
  }
  return UNIT_TONE[sellUnit as BuiltinSellUnit];
}

/** Colours per way of selling, so a glance tells a carton line from a unit line. */
const UNIT_TONE: Record<BuiltinSellUnit, Tone> = {
  UNIT: { chip: "", on: "bg-navy-700 text-white", bar: "border-l-navy-600", cell: "", dot: "bg-navy-600" },
  WHOLESALE: {
    chip: "border-brand-200 bg-brand-50 text-brand-800 hover:border-brand-500 hover:bg-brand-100",
    on: "bg-brand-700 text-white",
    bar: "border-l-brand-500",
    cell: "bg-brand-50/60 hover:bg-brand-100",
    dot: "bg-brand-500",
  },
  PACK: {
    chip: "border-good-200 bg-good-50 text-good-700 hover:border-good-500 hover:bg-good-100",
    on: "bg-good-700 text-white",
    bar: "border-l-good-700",
    cell: "bg-good-50/60 hover:bg-good-100",
    dot: "bg-good-700",
  },
  ROLL: {
    chip: "border-navy-200 bg-navy-50 text-navy-700 hover:border-navy-500 hover:bg-navy-100",
    on: "bg-navy-500 text-white",
    bar: "border-l-navy-300",
    cell: "bg-navy-50/60 hover:bg-navy-100",
    dot: "bg-navy-500",
  },
  CARTON: {
    chip: "border-ink-300 bg-ink-50 text-ink-800 hover:border-ink-500 hover:bg-ink-100",
    on: "bg-ink-800 text-white",
    bar: "border-l-ink-700",
    cell: "bg-ink-50 hover:bg-ink-100",
    dot: "bg-ink-700",
  },
};

/**
 * One customer being served. A cashier can have several open at once: while
 * one customer hunts for their purse or runs back for bread, the cashier opens
 * the next customer and keeps the queue moving, then switches back.
 *
 * Tickets are saved on this device, so a refresh, a crash or a power cut does
 * not throw away a half-rung sale.
 */
interface Ticket {
  id: string;
  /** "Customer 3", or a name the cashier typed ("Mama Bisi"). */
  label: string;
  cart: CartLine[];
  priceMode: PriceMode;
  discountInput: string;
  openedAt: number;
}

/** More than this and the tabs stop being readable; it is a queue, not a warehouse. */
/** Customers that can be held at once. A busy shop at closing time can queue many. */
const MAX_TICKETS = 30;

function makeTicket(n: number, mode: PriceMode): Ticket {
  return {
    id: `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    label: `Customer ${n}`,
    cart: [],
    priceMode: mode,
    discountInput: "",
    openedAt: Date.now(),
  };
}

interface ResolvedLine {
  line: CartLine;
  /** Price of ONE of what's being sold (a unit, a lot or a pack). */
  unitPriceKobo: number;
  priceType: PriceType;
  sellUnit: SellUnit;
  /** The shop's own name for it ("Bag"), when it's one they made. */
  ownName: string | null;
  /** Units in one of what's being sold. */
  size: number;
  /** Single units leaving stock for this line. */
  units: number;
  lineTotalKobo: number;
  available: number;
  over: boolean;
}

/** How many product tiles to paint when nothing is searched — a till is driven
 *  by scanning and typing, not by scrolling a thousand-item wall. */
const BROWSE_LIMIT = 60;

function TillInner({
  bootstrap,
  initialTheme = "light",
  onSignOut,
  onSignInNeeded,
}: {
  bootstrap: PosBootstrap;
  initialTheme?: "light" | "dark";
  /** Sign out of the till: online, a normal sign-out; offline, lock it here. */
  onSignOut: () => void;
  /** The server says the session has ended; the gate may renew it from the offline pass. */
  onSignInNeeded: () => void;
}) {
  const { org: bootOrg, branch, cashier, settings: bootSettings, permissions } = bootstrap;

  // Receipt look, kept up to date while the till stays open: a manager can
  // change the design at noon and the next receipt uses it, no reload needed.
  type ReceiptLook = Pick<
    PosBootstrap["settings"],
    | "receiptWidth"
    | "receiptHeader"
    | "receiptFooter"
    | "receiptShowLogo"
    | "receiptShowCashier"
    | "receiptAutoPrint"
    | "receiptDesign"
  > & { logoUrl: string | null };
  // Offline, start from the newest look this computer has seen.
  const [look, setLook] = useState<ReceiptLook | null>(() => {
    if (typeof window === "undefined" || navigator.onLine) return null;
    try {
      const saved = window.localStorage.getItem(`cw:receipt-look:${bootstrap.org.id}`);
      return saved ? (JSON.parse(saved) as ReceiptLook) : null;
    } catch {
      return null;
    }
  });
  const settings = useMemo(() => (look ? { ...bootSettings, ...look } : bootSettings), [bootSettings, look]);
  const org = useMemo(() => (look ? { ...bootOrg, logoUrl: look.logoUrl } : bootOrg), [bootOrg, look]);
  useEffect(() => {
    const KEY = `cw:receipt-look:${bootOrg.id}`;
    let stopped = false;
    const refresh = async () => {
      if (!navigator.onLine || document.hidden) return;
      try {
        const res = await fetchWithTimeout("/api/pos/receipt-settings", { cache: "no-store" }, 8000);
        if (!res.ok) return;
        const next = (await res.json()) as ReceiptLook;
        if (stopped) return;
        setLook(next);
        try {
          window.localStorage.setItem(KEY, JSON.stringify(next));
        } catch {
          /* storage full: fine */
        }
      } catch {
        /* offline: keep what we have */
      }
    };
    void refresh();
    lookNowRef.current = refresh;
    const timer = window.setInterval(refresh, 2 * 60_000);
    const onShow = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("online", onShow);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("online", onShow);
    };
  }, [bootOrg.id]);

  // Dark blue mode, shared with the back office through the same cookie.
  const [theme, setTheme] = useState<"light" | "dark">(initialTheme);
  const toggleTheme = useCallback(() => {
    setTheme((current) => {
      const next = current === "dark" ? "light" : "dark";
      document.cookie = `cw-theme=${next}; path=/; max-age=31536000; samesite=lax`;
      return next;
    });
  }, []);
  const router = useRouter();

  // Catalogue, held locally and kept fresh by the sync engine.
  const [allProducts, setProducts] = useState<StoredProduct[]>([]);
  // A cashier assigned to one department sees only its products. The till
  // holds the whole catalogue (see /api/pos/sync), so this is just a view.
  const department = bootstrap.cashier.department;
  const products = useMemo(
    () =>
      department
        ? allProducts.filter((p) => (p.department ?? "SUPERMARKET") === department)
        : allProducts,
    [allProducts, department],
  );
  const [stock, setStock] = useState<Map<string, number>>(new Map());
  const [ready, setReady] = useState(false);
  const [firstLoad, setFirstLoad] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [online, setOnline] = useState(true);
  const [queuedCount, setQueuedCount] = useState(0);
  /** Offline sales the server refused; kept on this device until retried. */
  const [stuck, setStuck] = useState<QueuedSale[]>([]);
  const [signInNeeded, setSignInNeeded] = useState(false);
  /** How far this computer's clock is from the server's, when it is badly wrong. */
  const [clockOff, setClockOff] = useState<{ here: number; real: number } | null>(null);

  // Check this computer's clock against the server every 15 minutes while online.
  // Sales are recorded at the server's time whatever this says, but a wrong
  // clock still puts the wrong date on offline receipts, so tell the cashier.
  useEffect(() => {
    let stopped = false;
    const check = async () => {
      if (typeof navigator !== "undefined" && !navigator.onLine) return;
      try {
        const sent = Date.now();
        const res = await fetchWithTimeout("/api/pos/time", { cache: "no-store" }, 6000);
        if (!res.ok) return;
        const { now } = (await res.json()) as { now: string };
        const here = (sent + Date.now()) / 2;
        const off = new Date(now).getTime() - here;
        if (!stopped) setClockOff(Math.abs(off) > 5 * 60_000 ? { here, real: here + off } : null);
      } catch {
        /* offline: check again later */
      }
    };
    void check();
    const timer = window.setInterval(check, 15 * 60_000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, []);
  /** A big catalogue's first download, page by page. */
  const [download, setDownload] = useState<{ done: number; total: number } | null>(null);

  // Sale in progress.
  const [search, setSearch] = useState("");
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [tickets, setTickets] = useState<Ticket[]>(() => [
    makeTicket(1, settings.defaultPriceMode),
  ]);
  const [activeId, setActiveId] = useState<string>(() => tickets[0].id);
  /** The "all customers" list is open. */
  const [showAllTickets, setShowAllTickets] = useState(false);
  const ticketSeq = useRef(1);
  /** True once saved customers have been read back. Saving waits for this,
   *  so the blank starting customer can never overwrite the saved ones. */
  const [ticketsReady, setTicketsReady] = useState(false);
  /** The line just scanned, highlighted so the cashier sees what landed. */
  const [lastKey, setLastKey] = useState<string | null>(null);

  const active = tickets.find((t) => t.id === activeId) ?? tickets[0];
  const cart = active.cart;
  const priceMode = active.priceMode;
  const orderDiscountInput = active.discountInput;

  const updateActive = useCallback(
    (fn: (t: Ticket) => Ticket) => {
      setTickets((prev) => prev.map((t) => (t.id === activeId ? fn(t) : t)));
    },
    [activeId],
  );
  const setOrderDiscountInput = useCallback(
    (value: string) => updateActive((t) => ({ ...t, discountInput: value })),
    [updateActive],
  );
  const ticketsKey = `cw:pos:tickets:${org.id}:${branch.id}:${cashier.id}`;

  // Overlays.
  const [payOpen, setPayOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<ReceiptData | null>(null);
  // Which saved sale the open receipt belongs to, how it was opened, and
  // whether it was printed before. Cashiers print each receipt once.
  const [receiptMeta, setReceiptMeta] = useState<{
    localId: string;
    mode: "sale" | "view";
    printedAt: string | null;
    returned: { at: string | null; by: string | null } | null;
    /** Items handed back since: money off, and the total now. */
    partReturn?: { kobo: number; totalNowKobo: number } | null;
  } | null>(null);
  const [mySalesOpen, setMySalesOpen] = useState(false);
  const [reloading, setReloading] = useState(false);
  // Set by the sync loop and the receipt-look loop, so the Reload button can run them now.
  const syncNowRef = useRef<() => Promise<void>>(async () => {});
  const lookNowRef = useRef<() => Promise<void>>(async () => {});
  const [cartOpen, setCartOpen] = useState(false); // small-screen cart sheet
  const [flash, setFlash] = useState<string | null>(null);
  // A clear stop when a sale would take more than is in stock.
  const [stockAlert, setStockAlert] = useState<{ title: string; body: string } | null>(null);
  const stockAlertTimer = useRef<number | null>(null);

  const dbRef = useRef<ReturnType<typeof getPosDb> | null>(null);
  const deviceIdRef = useRef<string>("");
  const scanRef = useRef<HTMLInputElement>(null);

  const focusScan = useCallback(() => {
    requestAnimationFrame(() => scanRef.current?.focus());
  }, []);

  // Adding a product from the till (admins, managers, storekeepers).
  const [newProductOpen, setNewProductOpen] = useState(false);
  const [stuckProducts, setStuckProducts] = useState<NewProductRow[]>([]);
  // Recording a supplier delivery on the till (storekeepers, managers, admins).
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [stuckDeliveries, setStuckDeliveries] = useState<PendingPurchase[]>([]);
  // The header's grouped menu.
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const away = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [menuOpen]);

  const flashMessage = useCallback((msg: string) => {
    setFlash(msg);
    window.setTimeout(
      () => setFlash((cur) => (cur === msg ? null : cur)),
      2200,
    );
  }, []);

  /**
   * Save a product typed into the New product form. With internet it goes
   * straight to the server. Without (or if the line drops), it is kept on this
   * computer, can be sold at once, and is sent first thing when the internet
   * is back. Either way it appears on the till straight away.
   */
  const saveNewProduct = useCallback(
    async (input: NewProductInput): Promise<string | null> => {
      const db = dbRef.current;
      if (!db) return "The till is still loading. Try again in a moment.";
      const id = newProductId();
      // Prices go as typed naira text, the same as the Products form: the
      // server reads a bare number as kobo, which would make ₦900 into ₦9.
      const naira = (n: number) => String(n);
      const kobo = (n: number) => Math.round(n * 100);
      const body = {
        ...input,
        sellingPrice: naira(input.sellingPrice),
        costPrice: naira(input.costPrice),
        wholesalePrice: naira(input.wholesalePrice),
        packPrice: naira(input.packPrice),
        rollPrice: naira(input.rollPrice),
        cartonPrice: naira(input.cartonPrice),
        extraUnits: input.extraUnits.map((u) => ({ ...u, price: naira(u.price) })),
        expiryDate: input.trackExpiry ? input.expiryDate : null,
        barcode: input.barcode || undefined,
        // Puts the product, and its opening stock, in the name of whoever added it.
        ...(bootstrap.offline?.pass ? { offlinePass: bootstrap.offline.pass } : {}),
      };
      const category = bootstrap.categories.find((c) => c.id === input.categoryId) ?? null;
      const product: StoredProduct = {
        id,
        name: input.name,
        sku: "",
        barcode: input.barcode || null,
        unit: input.unit,
        categoryId: category?.id ?? null,
        categoryName: category?.name ?? null,
        sellingPriceKobo: kobo(input.sellingPrice),
        wholesalePriceKobo: kobo(input.wholesalePrice),
        wholesaleMinQty: input.wholesaleMinQty,
        packQty: input.packQty,
        packPriceKobo: kobo(input.packPrice),
        rollQty: input.rollQty,
        rollPriceKobo: kobo(input.rollPrice),
        cartonQty: input.cartonQty,
        cartonPriceKobo: kobo(input.cartonPrice),
        extraUnits: input.extraUnits.map((u) => ({ id: u.id, name: u.name, qty: u.qty, priceKobo: kobo(u.price) })),
        priceChangedAt: null,
        imageThumb: null,
        trackExpiry: input.trackExpiry,
        expiryDate: input.trackExpiry && input.expiryDate ? input.expiryDate : null,
        isActive: true,
        version: 0,
        department: input.department ?? cashier.department ?? "SUPERMARKET",
        minStock: input.minStock,
      };
      const showOnTill = (p: StoredProduct) => {
        setProducts((prev) => [...prev.filter((x) => x.id !== p.id), p]);
        setStock((prev) => new Map(prev).set(p.id, input.openingStock));
      };

      const online = typeof navigator === "undefined" || navigator.onLine;
      if (online && !netRecentlyFailed()) {
        try {
          const res = await fetchWithTimeout(
            "/api/products",
            { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, clientId: id }) },
            8000,
          );
          const data = await res.json().catch(() => null);
          if (res.ok) {
            const saved: StoredProduct = {
              ...product,
              sku: data?.product?.sku ?? "",
              version: data?.product?.version ?? 0,
            };
            await db.products.put(saved);
            await db.stock.put({ productId: id, quantity: input.openingStock });
            showOnTill(saved);
            setNewProductOpen(false);
            flashMessage(`${input.name} added`);
            focusScan();
            return null;
          }
          if (res.status !== 401 && res.status < 500) {
            const fields = data && typeof data.fields === "object" && data.fields ? Object.values(data.fields as Record<string, string>) : [];
            return String(fields[0] ?? data?.error ?? "Couldn't save the product.");
          }
          // Signed out or a server problem: keep it here and send it later.
        } catch {
          // No internet after all: keep it on this computer.
        }
      }

      await addOfflineProduct(db, { id, product, input: body, openingStock: input.openingStock, createdAt: Date.now() });
      showOnTill(product);
      setNewProductOpen(false);
      flashMessage(`${input.name} added. It will be sent when the internet is back.`);
      focusScan();
      return null;
    },
    [bootstrap.categories, bootstrap.offline, cashier.department, flashMessage, focusScan],
  );

  // ── Receiving goods on the till ─────────────────────────────────────────────
  // The same form as Purchases in the back office, finding products in the
  // till's own list so it works with no internet.
  const localPicker = useMemo(() => {
    const toPick = (p: StoredProduct): PickProduct => ({
      id: p.id,
      name: p.name,
      sku: p.sku,
      barcode: p.barcode,
      unit: p.unit,
      // The till doesn't keep cost prices (cashiers share this computer).
      costPriceKobo: 0,
      packQty: p.packQty ?? 0,
      rollQty: p.rollQty ?? 0,
      cartonQty: p.cartonQty ?? 0,
      extraUnits: p.extraUnits ?? [],
      trackExpiry: p.trackExpiry,
    });
    return {
      search: (q: string) => {
        const t = q.trim().toLowerCase();
        if (t.length < 2) return [];
        return products
          .filter(
            (p) =>
              p.isActive !== false &&
              (p.name.toLowerCase().includes(t) || p.sku.toLowerCase().includes(t) || (p.barcode ?? "").toLowerCase() === t),
          )
          .slice(0, 12)
          .map(toPick);
      },
      byBarcode: (code: string) => {
        const c = code.trim();
        const p = products.find((x) => x.barcode === c && x.isActive !== false);
        return p ? toPick(p) : null;
      },
    };
  }, [products]);

  /**
   * Save a delivery from the Receive goods form. With internet it goes
   * straight to the server; without, it is kept on this computer and sent when
   * the internet is back. Either way the stock goes up on this till at once,
   * and the delivery is put in the name of whoever is on the till.
   */
  const saveDelivery = useCallback(
    async (payload: PurchasePayload): Promise<PurchaseSaveResult> => {
      const db = dbRef.current;
      if (!db) return { ok: false, error: "The till is still loading. Try again in a moment." };
      const id = newProductId();
      const body = {
        ...payload,
        branchId: branch.id,
        clientId: id,
        ...(bootstrap.offline?.pass ? { offlinePass: bootstrap.offline.pass } : {}),
      };
      const units: Record<string, number> = {};
      for (const l of payload.lines) units[l.productId] = round3((units[l.productId] ?? 0) + Number(l.quantity));
      const raiseOnTill = () =>
        setStock((prev) => {
          const next = new Map(prev);
          for (const [p, n] of Object.entries(units)) next.set(p, round3((next.get(p) ?? 0) + n));
          return next;
        });

      const online = typeof navigator === "undefined" || navigator.onLine;
      if (online && !netRecentlyFailed()) {
        try {
          const res = await fetchWithTimeout(
            "/api/purchases",
            { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
            12000,
          );
          const data = await res.json().catch(() => null);
          if (res.ok) {
            for (const [p, n] of Object.entries(units)) {
              const cur = (await db.stock.get(p))?.quantity ?? 0;
              await db.stock.put({ productId: p, quantity: round3(cur + n) });
            }
            raiseOnTill();
            setReceiveOpen(false);
            flashMessage(`Delivery recorded${data?.purchase?.reference ? ` (${data.purchase.reference})` : ""}`);
            focusScan();
            return { ok: true };
          }
          if (res.status !== 401 && res.status < 500) {
            return { ok: false, error: data?.error, fields: data?.fields };
          }
          // Signed out or a server problem: keep it here and send it later.
        } catch {
          // No internet after all: keep it on this computer.
        }
      }

      const lines = payload.lines as unknown as { lineTotalKobo?: number }[];
      const totalKobo =
        lines.reduce((t, l) => t + (Number(l.lineTotalKobo) || 0), 0) +
        (Number(payload.transportKobo) || 0) +
        (Number(payload.otherCostKobo) || 0);
      await addPendingPurchase(db, {
        id,
        payload: body,
        units,
        summary: {
          supplier: (bootstrap.suppliers ?? []).find((x) => x.id === payload.supplierId)?.name ?? "Supplier",
          lines: payload.lines.length,
          totalKobo,
        },
        createdAt: Date.now(),
      });
      raiseOnTill();
      setReceiveOpen(false);
      flashMessage("Delivery recorded on this computer. It will be sent when the internet is back.");
      focusScan();
      return { ok: true };
    },
    [branch.id, bootstrap.offline, bootstrap.suppliers, flashMessage, focusScan],
  );

  const loadRecent = useCallback(
    () => (dbRef.current ? listRecent(dbRef.current) : Promise.resolve([] as RecentSale[])),
    [],
  );

  // ── Reload: pull new products, prices and the receipt look now ─────────────
  const reloadTill = useCallback(async () => {
    if (reloading) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      flashMessage("You're offline. Reload needs the internet.");
      return;
    }
    setReloading(true);
    try {
      await Promise.all([syncNowRef.current(), lookNowRef.current()]);
      // New categories and settings come with the page itself.
      router.refresh();
      flashMessage("Till is up to date");
    } catch {
      flashMessage("Couldn't reload. Check the internet and try again.");
    } finally {
      setReloading(false);
      focusScan();
    }
  }, [reloading, flashMessage, router, focusScan]);

  // ── Boot: load from IndexedDB (instant), then catch up with a sync ──────────
  useEffect(() => {
    let cancelled = false;

    (async () => {
      let db: ReturnType<typeof getPosDb>;
      try {
        db = getPosDb(org.id, branch.id);
      } catch (error) {
        if (!cancelled) {
          setReady(true);
          setSyncError(
            error instanceof Error
              ? error.message
              : "Offline storage unavailable.",
          );
        }
        return;
      }
      dbRef.current = db;
      deviceIdRef.current = getDeviceId();

      // Bring back any customers that were still open when the page closed.
      try {
        const saved = window.localStorage.getItem(ticketsKey);
        const parsed = saved
          ? (JSON.parse(saved) as {
              tickets: Ticket[];
              activeId: string;
              seq: number;
            })
          : null;
        if (
          !cancelled &&
          parsed &&
          Array.isArray(parsed.tickets) &&
          parsed.tickets.length > 0
        ) {
          setTickets(parsed.tickets);
          setActiveId(
            parsed.tickets.some((t) => t.id === parsed.activeId)
              ? parsed.activeId
              : parsed.tickets[0].id,
          );
          ticketSeq.current = Math.max(parsed.seq || 1, parsed.tickets.length);
        }
      } catch {
        // Corrupt or blocked storage: start with one fresh customer.
      }
      if (!cancelled) setTicketsReady(true);
      if (!cancelled)
        setOnline(typeof navigator === "undefined" ? true : navigator.onLine);

      try {
        const existing = await loadCatalog(db);
        if (!cancelled && existing.products.length) {
          setProducts(existing.products);
          setStock(existing.stock);
          setReady(true);
        } else if (!cancelled) {
          setFirstLoad(true);
        }

        const pending = await queueCount(db);
        if (!cancelled) setQueuedCount(pending);
        const setAside = await listStuck(db);
        if (!cancelled) setStuck(setAside);

        // Ask the browser to keep this till's data (products, unsent sales)
        // for good. Without it, Chrome may clear site data to free disk space,
        // which is a real risk over weeks offline. Silently ignored if refused.
        void navigator.storage?.persist?.().catch(() => false);

        await runSync(db, deviceIdRef.current, pending, (done, total) => setDownload({ done, total }));
        const fresh = await loadCatalog(db);
        if (!cancelled) {
          setProducts(fresh.products);
          setStock(fresh.stock);
        }
      } catch (error) {
        if (!cancelled) {
          setSyncError(
            error instanceof Error
              ? error.message
              : "Couldn't reach the server.",
          );
        }
      } finally {
        if (!cancelled) {
          setFirstLoad(false);
          setReady(true);
          focusScan();
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [org.id, branch.id, focusScan, ticketsKey]);

  // ── Save open customers on this device after every change ───────────────────
  useEffect(() => {
    if (!ticketsReady) return;
    try {
      window.localStorage.setItem(
        ticketsKey,
        JSON.stringify({ tickets, activeId, seq: ticketSeq.current }),
      );
    } catch {
      // Storage full or blocked: the sale still works, it just won't survive a reload.
    }
  }, [tickets, activeId, ticketsKey, ticketsReady]);

  // ── Keep the catalogue fresh: delta-poll, flush any queued sales ────────────
  useEffect(() => {
    if (!ready) return;
    const db = dbRef.current;
    if (!db) return;
    let stopped = false;

    const flushQueue = async () => {
      // Products added here offline go first: sales of them need them on the server.
      for (const row of await listNewProducts(db)) {
        const res = await fetchWithTimeout(
          "/api/products",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ...row.input, clientId: row.id }),
          },
          15000,
        );
        if (res.ok) {
          await dropNewProduct(db, row.id);
        } else if (res.status === 401) {
          throw new SignInNeeded();
        } else if (res.status >= 400 && res.status < 500) {
          // Refused (a barcode already in use, say). Keep it on this computer
          // and say so; its sales wait too, so nothing is lost.
          const data = await res.json().catch(() => null);
          const fields = data && typeof data.fields === "object" && data.fields ? Object.values(data.fields as Record<string, string>) : [];
          await markNewProductStuck(db, row.id, String(fields[0] ?? data?.error ?? `Refused (${res.status}).`));
        } else {
          throw new Error(`Couldn't send a new product (${res.status}).`);
        }
      }
      setStuckProducts(await stuckNewProducts(db));

      // Then deliveries: after new products (a delivery may include one) and
      // before sales (a sale may need the stock it brought).
      for (const row of await listPendingPurchases(db)) {
        const res = await fetchWithTimeout(
          "/api/purchases",
          { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(row.payload) },
          15000,
        );
        if (res.ok) {
          await dropPendingPurchase(db, row.id);
        } else if (res.status === 401) {
          throw new SignInNeeded();
        } else if (res.status >= 400 && res.status < 500) {
          const data = await res.json().catch(() => null);
          const fields = data && typeof data.fields === "object" && data.fields ? Object.values(data.fields as Record<string, string>) : [];
          await markPurchaseStuck(db, row.id, String(fields[0] ?? data?.error ?? `Refused (${res.status}).`));
        } else {
          throw new Error(`Couldn't send a delivery (${res.status}).`);
        }
      }
      setStuckDeliveries(await stuckPurchases(db));

      const queued = await listQueued(db);
      for (const item of queued) {
        try {
          // Mark it as an offline sale so the server records it as it happened.
          let body = item.body;
          try {
            // sentAt lets the server correct for a wrong computer clock.
            body = JSON.stringify({ ...JSON.parse(item.body), queued: true, sentAt: new Date().toISOString() });
          } catch {
            /* send as stored */
          }
          const res = await fetchWithTimeout(
            "/api/pos/sales",
            { method: "POST", headers: { "content-type": "application/json" }, body },
            15000,
          );
          if (res.ok) {
            const data = (await res.json()) as SaleResult;
            // Off the waiting list first: the server's figure now includes this sale.
            await dropQueued(db, item.localId);
            await applyServerStock(db, data.stock);
            if (data.sale?.receiptNo) await markSaleSent(db, item.localId, data.sale.receiptNo);
          } else if (res.status === 409) {
            // Already recorded on the server: safe to let go.
            await dropQueued(db, item.localId);
          } else if (res.status === 401) {
            // Signed out (sign-ins last 12 hours). Keep everything and say so.
            throw new SignInNeeded();
          } else if (res.status >= 400 && res.status < 500) {
            // Refused for a reason a retry won't fix. NEVER delete it: the
            // money was taken. Set it aside, tell the cashier, carry on.
            const data = (await res.json().catch(() => null)) as { error?: string } | null;
            await markStuck(db, item.localId, data?.error ?? `Refused (${res.status})`);
          } else {
            break; // server trouble — try the whole queue again next tick
          }
        } catch (error) {
          if (error instanceof SignInNeeded) throw error;
          break; // still offline
        }
      }
      setStuck(await listStuck(db));
    };

    // One sync at a time: on a slow line a new one every 20 seconds would pile
    // up stuck requests and use up the browser's connections to the site.
    let running = false;
    let lastOk = true;
    const tick = async () => {
      if (stopped || running || (typeof navigator !== "undefined" && !navigator.onLine))
        return;
      if (typeof document !== "undefined" && document.hidden) return;
      running = true;
      try {
        setSyncing(true);
        await flushQueue();
        const pending = await queueCount(db);
        const out = await runSync(db, deviceIdRef.current, pending, (done, total) => setDownload({ done, total }));
        if (!stopped && (out.changed || out.stockChanged)) {
          const fresh = await loadCatalog(db);
          setProducts(fresh.products);
          setStock(fresh.stock);
        }
        if (!stopped) {
          setQueuedCount(pending);
          setSyncError(null);
          setSignInNeeded(false);
        }
        lastOk = true;
      } catch (error) {
        lastOk = false;
        if (!stopped) {
          const signedOut = error instanceof SignInNeeded || (error instanceof Error && error.message.includes("(401)"));
          setSignInNeeded(signedOut);
          if (signedOut) onSignInNeeded();
          setQueuedCount(await queueCount(db));
          setSyncError(signedOut ? "Sign in again to send saved sales." : error instanceof Error ? error.message : "Sync failed.");
        }
      } finally {
        running = false;
        if (!stopped) setSyncing(false);
      }
    };

    syncNowRef.current = async () => {
      // Wait for a sync already running, then run a fresh one.
      for (let i = 0; running && i < 60; i++) await new Promise((r) => setTimeout(r, 250));
      await tick();
      if (!lastOk) throw new Error("sync failed");
    };
    const id = window.setInterval(tick, 20000);
    const onFocus = () => void tick();
    const onOnline = () => {
      setOnline(true);
      void tick();
    };
    const onOffline = () => setOnline(false);
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      stopped = true;
      window.clearInterval(id);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [ready]);

  // ── Keep the scanner's cursor home ──────────────────────────────────────────
  // A hardware barcode scanner types into whatever is focused and hits Enter. If
  // focus drifts to the page body (after a tap, after an overlay closes) the next
  // scan goes nowhere. So when nothing else wants the keyboard, the scan field
  // quietly takes it back. It never steals focus from a field the cashier is
  // actually typing in, nor from an open dialog.
  useEffect(() => {
    const id = window.setInterval(() => {
      if (payOpen || receipt || cartOpen || mySalesOpen || newProductOpen || receiveOpen || menuOpen) return;
      const active = document.activeElement;
      if (active && active !== document.body) return;
      scanRef.current?.focus();
    }, 600);
    return () => window.clearInterval(id);
  }, [payOpen, receipt, cartOpen, mySalesOpen, newProductOpen, receiveOpen, menuOpen]);

  // ── Keyboard: Esc closes, F2 next customer, F8 charge ──────────────────────
  // Function keys because a scanner never sends them, so a scan can't trigger
  // one by accident, and they work whichever field has focus.
  const shortcuts = useRef<{ newCustomer: () => void; charge: () => void }>({
    newCustomer: () => {},
    charge: () => {},
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The New product and Receive goods screens have their own keys.
      if (newProductOpen || receiveOpen) return;
      if (e.key === "Escape") {
        if (receipt) setReceipt(null);
        else if (mySalesOpen) setMySalesOpen(false);
        else if (payOpen) setPayOpen(false);
        else if (cartOpen) setCartOpen(false);
        return;
      }
      if (receipt || payOpen) return;
      if (e.key === "F3") {
        e.preventDefault();
        setShowAllTickets((v) => !v);
        return;
      }
      if (e.key === "F4") {
        e.preventDefault();
        setMySalesOpen((v) => !v);
        return;
      }
      if (e.key === "F2") {
        e.preventDefault();
        shortcuts.current.newCustomer();
      } else if (e.key === "F8") {
        e.preventDefault();
        shortcuts.current.charge();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [receipt, payOpen, cartOpen, mySalesOpen, newProductOpen, receiveOpen]);

  // ── Lookup indexes for the scanner ──────────────────────────────────────────
  const byBarcode = useMemo(() => {
    const m = new Map<string, StoredProduct>();
    for (const p of products) if (p.barcode) m.set(p.barcode, p);
    return m;
  }, [products]);

  const bySku = useMemo(() => {
    const m = new Map<string, StoredProduct>();
    for (const p of products) m.set(p.sku.toLowerCase(), p);
    return m;
  }, [products]);

  // ── Category chips: only the categories that actually hold stock-list items ──
  const categoryChips = useMemo(() => {
    const present = new Set<string>();
    for (const p of products) if (p.categoryId) present.add(p.categoryId);
    const named = new Map(bootstrap.categories.map((c) => [c.id, c]));
    const chips = bootstrap.categories
      .filter((c) => present.has(c.id))
      .map((c) => ({ id: c.id, name: c.name, color: c.color }));
    // Any category on a product but missing from the bootstrap list (added since
    // boot) still deserves a chip.
    for (const p of products) {
      if (
        p.categoryId &&
        !named.has(p.categoryId) &&
        !chips.some((c) => c.id === p.categoryId)
      ) {
        chips.push({
          id: p.categoryId,
          name: p.categoryName ?? "Other",
          color: null,
        });
      }
    }
    return chips;
  }, [products, bootstrap.categories]);

  // ── The visible product list ────────────────────────────────────────────────
  const query = search.trim().toLowerCase();
  const filtered = useMemo(() => {
    let list = products;
    if (activeCategory)
      list = list.filter((p) => p.categoryId === activeCategory);
    if (query) {
      list = list.filter(
        (p) =>
          p.name.toLowerCase().includes(query) ||
          p.sku.toLowerCase().includes(query) ||
          (p.barcode ? p.barcode.toLowerCase().includes(query) : false),
      );
    }
    const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name));
    return sorted;
  }, [products, activeCategory, query]);

  const browsing = !query; // no search term → cap the paint
  const visible = browsing
    ? filtered.slice(0, BROWSE_LIMIT)
    : filtered.slice(0, 120);

  // ── Cart maths ──────────────────────────────────────────────────────────────
  const orderDiscountKobo = useMemo(() => {
    const n = Number(orderDiscountInput.replace(/[^0-9.]/g, ""));
    return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
  }, [orderDiscountInput]);

  const productsById = useMemo(
    () => new Map(products.map((p) => [p.id, p])),
    [products],
  );

  const resolved: ResolvedLine[] = useMemo(() => {
    // A held sale may be hours old: price it from today's catalogue, not the
    // copy saved when the item was scanned. A pack or lot the product no
    // longer has falls back to single units.
    const priced = cart.map((saved) => {
      const product = productsById.get(saved.product.id) ?? saved.product;
      const option =
        sellOption(product, toSellUnit(saved.sellUnit)) ?? sellOption(product, "UNIT")!;
      return { saved, product, option, units: round3(saved.quantity * option.size) };
    });
    const perProduct = new Map<string, number>();
    for (const p of priced) perProduct.set(p.product.id, (perProduct.get(p.product.id) ?? 0) + p.units);
    return priced.map(({ saved, product, option, units }) => {
      const line: CartLine = {
        ...saved,
        product,
        sellUnit: option.sellUnit,
        priceMode: option.sellUnit === "WHOLESALE" ? "WHOLESALE" : "RETAIL",
      };
      const lineTotalKobo = Math.max(
        0,
        Math.round(option.priceKobo * line.quantity) - line.discountKobo,
      );
      const available = stock.get(product.id) ?? 0;
      return {
        line,
        unitPriceKobo: option.priceKobo,
        priceType: (option.sellUnit === "WHOLESALE" ? "WHOLESALE" : "RETAIL") as PriceType,
        sellUnit: option.sellUnit,
        ownName: option.sellUnit.startsWith("X:") ? option.name : null,
        size: option.size,
        units,
        lineTotalKobo,
        available,
        // One product can be on several lines (units, lots, packs), so check
        // the stock against all of them together, not each line alone.
        over: (perProduct.get(product.id) ?? 0) > available,
      };
    });
  }, [cart, productsById, stock]);

  const totals = useMemo(() => {
    return computeTotals(
      resolved.map((r) => ({
        unitPriceKobo: r.unitPriceKobo,
        quantity: r.line.quantity,
        discountKobo: r.line.discountKobo,
      })),
      orderDiscountKobo,
      settings.vatEnabled
        ? {
            enabled: true,
            basisPoints: settings.vatBasisPoints,
            inclusive: settings.vatInclusive,
          }
        : undefined,
    );
  }, [
    resolved,
    orderDiscountKobo,
    settings.vatEnabled,
    settings.vatBasisPoints,
    settings.vatInclusive,
  ]);

  const itemCount = round3(resolved.reduce((n, r) => n + r.line.quantity, 0));

  /** How many of each product are already in THIS customer's basket, for the tile badges. */
  const inCart = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of resolved)
      m.set(r.line.product.id, round3((m.get(r.line.product.id) ?? 0) + r.units));
    return m;
  }, [resolved]);
  const stockBlocked = resolved.some((r) => r.over);

  // ── Stock guard: never more than is on the shelf ────────────────────────────
  const showStockAlert = useCallback((title: string, body: string) => {
    setStockAlert({ title, body });
    if (stockAlertTimer.current) window.clearTimeout(stockAlertTimer.current);
    stockAlertTimer.current = window.setTimeout(() => setStockAlert(null), 6000);
  }, []);

  /**
   * Would this basket take more of a product than is in stock? Returns a
   * message to show, or null if it's fine. Counts every line of the product
   * (single pieces, packs, lots) together, in pieces.
   */
  const checkStock = useCallback(
    (lines: CartLine[], productId: string): { title: string; body: string } | null => {
      const product = productsById.get(productId) ?? lines.find((l) => l.product.id === productId)?.product;
      if (!product) return null;
      let want = 0;
      for (const l of lines) {
        if (l.product.id !== productId) continue;
        const option = sellOption(product, toSellUnit(l.sellUnit)) ?? sellOption(product, "UNIT")!;
        want = round3(want + l.quantity * option.size);
      }
      const have = Math.max(0, stock.get(productId) ?? 0);
      if (want <= have) return null;
      const unit = product.unit || "pcs";
      if (have <= 0) {
        return {
          title: `${product.name} is out of stock`,
          body: "It can't be sold until stock is received or recounted. Ask a manager to check the shelf.",
        };
      }
      return {
        title: `Only ${fmtQty(have)} ${unit} of ${product.name} left${
          stockBreakdownText(have, product, unit) ? ` (${stockBreakdownText(have, product, unit)})` : ""
        }`,
        body: `This sale needs ${fmtQty(want)} ${unit}. You can't sell more than what is in stock. Reduce the quantity.`,
      };
    },
    [productsById, stock],
  );

  // ── Cart operations ─────────────────────────────────────────────────────────
  const addToCart = useCallback(
    (
      product: StoredProduct,
      mode: SellUnit | PriceMode = settings.defaultPriceMode,
      qty = 1,
    ) => {
      // Sold the way asked, if the product is sold that way; otherwise by the unit.
      const realUnit: SellUnit = sellOption(product, toSellUnit(mode))?.sellUnit ?? "UNIT";
      const key = lineKey(product.id, realUnit);
      // What the basket would be after this, checked against stock first.
      const existing = cart.find((l) => l.key === key);
      const nextLines: CartLine[] = existing
        ? cart.map((l) => (l.key === key ? { ...l, quantity: round3(l.quantity + qty) } : l))
        : [
            ...cart,
            { key, product, quantity: qty, discountKobo: 0, sellUnit: realUnit, priceMode: realUnit === "WHOLESALE" ? "WHOLESALE" : "RETAIL" },
          ];
      const problem = checkStock(nextLines, product.id);
      if (problem) {
        showStockAlert(problem.title, problem.body);
        return;
      }
      updateActive((t) => {
        // Tapping "wholesale" again adds another lot to the SAME line:
        // "Dettol, 10 wholesale", never ten separate Dettol lines.
        const i = t.cart.findIndex((l) => l.key === key);
        if (i >= 0) {
          const next = [...t.cart];
          next[i] = { ...next[i], quantity: round3(next[i].quantity + qty) };
          return { ...t, cart: next };
        }
        // Newest at the top: the cashier's eye is on the top of the list.
        return {
          ...t,
          cart: [
            {
              key,
              product,
              quantity: qty,
              discountKobo: 0,
              sellUnit: realUnit,
              priceMode: realUnit === "WHOLESALE" ? "WHOLESALE" : "RETAIL",
            },
            ...t.cart,
          ],
        };
      });
      setLastKey(key);
      const days = daysToExpiry(product.expiryDate);
      if (days !== null && days < 0) {
        flashMessage(`${product.name}: the stock on record is expired. Check the pack before you sell it.`);
      }
    },
    [updateActive, settings.defaultPriceMode, flashMessage, cart, checkStock, showStockAlert],
  );


  const setQty = useCallback(
    (key: string, qty: number) => {
      const line = cart.find((l) => l.key === key);
      if (line && qty > line.quantity) {
        const nextLines = cart.map((l) => (l.key === key ? { ...l, quantity: round3(qty) } : l));
        const problem = checkStock(nextLines, line.product.id);
        if (problem) {
          showStockAlert(problem.title, problem.body);
          return;
        }
      }
      updateActive((t) => ({
        ...t,
        cart:
          qty <= 0
            ? t.cart.filter((l) => l.key !== key)
            : t.cart.map((l) =>
                l.key === key ? { ...l, quantity: round3(qty) } : l,
              ),
      }));
    },
    [updateActive, cart, checkStock, showStockAlert],
  );

  const removeLine = useCallback(
    (key: string) =>
      updateActive((t) => ({
        ...t,
        cart: t.cart.filter((l) => l.key !== key),
      })),
    [updateActive],
  );

  /** Empty the current customer's basket but keep them open. */
  const clearSale = useCallback(() => {
    updateActive((t) => ({
      ...t,
      cart: [],
      discountInput: "",
      priceMode: settings.defaultPriceMode,
    }));
  }, [updateActive, settings.defaultPriceMode]);

  /** Serve the next person while this one is held. */
  const newCustomer = useCallback(() => {
    if (tickets.length >= MAX_TICKETS) {
      flashMessage(
        `You can hold up to ${MAX_TICKETS} customers. Finish one first.`,
      );
      return;
    }
    // Re-use an empty ticket instead of piling up blank tabs.
    const empty = tickets.find((t) => t.cart.length === 0 && t.id !== activeId);
    if (empty) {
      setActiveId(empty.id);
    } else {
      ticketSeq.current += 1;
      const t = makeTicket(ticketSeq.current, settings.defaultPriceMode);
      setTickets((prev) => [...prev, t]);
      setActiveId(t.id);
    }
    setLastKey(null);
    focusScan();
  }, [tickets, activeId, settings.defaultPriceMode, flashMessage, focusScan]);

  const switchTo = useCallback(
    (id: string) => {
      setActiveId(id);
      setLastKey(null);
      focusScan();
    },
    [focusScan],
  );

  // Every held customer reachable: the tab strip scrolls the chosen one into
  // view, has arrows when it overflows, and "All customers" lists them all.
  const tabStripRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    // By position, not id: ticket ids are made fresh on each load, so an id in
    // the page's HTML would not match the browser's copy.
    const i = tickets.findIndex((t) => t.id === activeId);
    const el = tabStripRef.current?.children[i] as HTMLElement | undefined;
    el?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
  }, [activeId, tickets]);

  /** Close a customer: after their sale, or because they walked away. */
  const closeTicket = useCallback(
    (id: string) => {
      setTickets((prev) => {
        const rest = prev.filter((t) => t.id !== id);
        if (rest.length === 0) {
          ticketSeq.current += 1;
          const fresh = makeTicket(
            ticketSeq.current,
            settings.defaultPriceMode,
          );
          setActiveId(fresh.id);
          return [fresh];
        }
        if (id === activeId) setActiveId(rest[rest.length - 1].id);
        return rest;
      });
      setLastKey(null);
    },
    [activeId, settings.defaultPriceMode],
  );

  const [scanReady, setScanReady] = useState(false);

  const renameActive = useCallback(
    (label: string) =>
      updateActive((t) => ({ ...t, label: label.slice(0, 40) })),
    [updateActive],
  );

  // ── Scanner / search Enter ──────────────────────────────────────────────────
  const onScanEnter = useCallback(() => {
    const raw = search.trim();
    if (!raw) return;
    const exact = byBarcode.get(raw) ?? bySku.get(raw.toLowerCase());
    if (exact) {
      addToCart(exact);
      setSearch("");
      flashMessage(`Added ${exact.name}`);
      return;
    }
    // One match for a typed query? Take it. Otherwise leave the term as a filter.
    if (filtered.length === 1) {
      addToCart(filtered[0]);
      setSearch("");
      flashMessage(`Added ${filtered[0].name}`);
    } else if (filtered.length === 0) {
      // Scanned something from the other department? Say so, rather than a
      // puzzling "no product".
      const other = department
        ? allProducts.find((p) => p.barcode === raw || p.sku.toLowerCase() === raw.toLowerCase())
        : undefined;
      flashMessage(
        other
          ? `${other.name} is a ${other.department === "PHARMACY" ? "pharmacy" : "supermarket"} product. Send the customer to that counter.`
          : "No product matches that.",
      );
    }
  }, [search, byBarcode, bySku, filtered, addToCart, flashMessage, department, allProducts]);

  const pickProduct = useCallback(
    (product: StoredProduct, mode?: SellUnit | PriceMode) => {
      addToCart(product, mode);
      focusScan();
    },
    [addToCart, focusScan],
  );

  // ── Completing the sale ─────────────────────────────────────────────────────
  const buildReceipt = useCallback(
    (sale: SaleResult["sale"], offline: boolean): ReceiptData => ({
      receiptNo: offline ? null : sale.receiptNo,
      soldAt: sale.soldAt,
      cashierName: cashier.name,
      items: resolved.map((r) => ({
        name: r.line.product.name,
        // "10 wholesale (6 pcs)", "2 pack (12 pcs)", "3 pcs".
        unit: sellUnitLabel(r.sellUnit, r.size, r.line.product.unit || "pcs", r.ownName),
        quantity: r.line.quantity,
        unitPriceKobo: r.unitPriceKobo,
        lineTotalKobo: r.lineTotalKobo,
      })),
      subtotalKobo: sale.subtotalKobo,
      discountKobo: sale.discountKobo,
      taxKobo: sale.taxKobo,
      totalKobo: sale.totalKobo,
      paidKobo: sale.paidKobo,
      balanceKobo: sale.balanceKobo,
      tenderedKobo: sale.tenderedKobo,
      changeKobo: sale.changeKobo,
      paymentMethod: sale.paymentMethod,
      offline,
    }),
    [resolved, cashier.name],
  );

  const completeSale = useCallback(
    async (pay: PayPayload) => {
      const db = dbRef.current;
      if (!db) return;
      // The customer being charged. Captured now so the right tab closes even
      // if anything else changes while the payment is in flight.
      const saleTicketId = active.id;
      const localId =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `cw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

      const allWholesale = resolved.every(
        (r) => r.line.priceMode === "WHOLESALE",
      );
      const body = JSON.stringify({
        localId,
        deviceId: deviceIdRef.current,
        // Whose sale this is, even if it is sent later under someone else's session.
        ...(bootstrap.offline?.pass ? { offlinePass: bootstrap.offline.pass } : {}),
        // Each line carries its own mode below; this sale-level one is only a
        // summary for reports (wholesale if every item was wholesale).
        priceMode: allWholesale ? "WHOLESALE" : "RETAIL",
        lines: resolved.map(({ line: l, sellUnit }) => ({
          productId: l.product.id,
          // How many lots or packs; the server turns these into units.
          quantity: l.quantity,
          discountKobo: l.discountKobo,
          priceMode: l.priceMode,
          sellUnit,
        })),
        orderDiscountKobo,
        payments: pay.payments,
        tenderedKobo: pay.tenderedKobo,
        customerId: pay.customerId,
        soldAt: new Date().toISOString(),
      });

      setSubmitting(true);
      setPayError(null);
      try {
        // No internet, or it failed moments ago? Don't make the customer wait
        // for it: save the sale on this computer straight away (the catch
        // below). Otherwise give the server 8 seconds. The sale has a fixed
        // localId, so if the server did get it, sending it again later can't
        // record it twice.
        if (netRecentlyFailed()) throw new Error("offline");
        const res = await fetchWithTimeout(
          "/api/pos/sales",
          { method: "POST", headers: { "content-type": "application/json" }, body },
          8000,
        );
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          setPayError(
            (data && data.error) || "Couldn't complete the sale. Try again.",
          );
          setSubmitting(false);
          return;
        }
        const result = data as SaleResult;
        const shown = await applyServerStock(db, result.stock);
        setStock((prev) => {
          const m = new Map(prev);
          for (const s of shown) m.set(s.p, s.q);
          return m;
        });
        const done = buildReceipt(result.sale, false);
        await rememberSale(db, summarise(localId, done, false, cashier.id));
        setReceiptMeta({ localId, mode: "sale", printedAt: null, returned: null });
        setReceipt(done);
        setPayOpen(false);
        setSubmitting(false);
        closeTicket(saleTicketId);
        focusScan();
      } catch {
        // Network dropped mid-sale. Queue it under its localId (safe to replay),
        // move stock locally so the next customer sees the right figure, and give
        // the cashier a receipt marked offline. The queue flushes when back online.
        // Units, summed per product: 10 wholesale lots of 6 is 60 off the shelf.
        const leaving = new Map<string, number>();
        for (const r of resolved)
          leaving.set(r.line.product.id, round3((leaving.get(r.line.product.id) ?? 0) + r.units));
        // Kept with the waiting sale, so the count stays lowered until it is sent.
        await enqueueSale(db, localId, body, Object.fromEntries(leaving));
        const localStock = [...leaving].map(([p, units]) => ({
          p,
          q: round3((stock.get(p) ?? 0) - units),
        }));
        await applyStockDeltas(db, localStock);
        setStock((prev) => {
          const m = new Map(prev);
          for (const s of localStock) m.set(s.p, s.q);
          return m;
        });
        setQueuedCount(await queueCount(db));
        const queuedReceipt = buildReceipt(
            {
              id: localId,
              receiptNo: "",
              soldAt: new Date().toISOString(),
              subtotalKobo: totals.subtotalKobo,
              discountKobo: totals.discountKobo,
              taxKobo: totals.taxKobo,
              totalKobo: totals.totalKobo,
              paidKobo: pay.paidKobo,
              balanceKobo: pay.balanceKobo,
              tenderedKobo: pay.tenderedKobo,
              changeKobo: pay.changeKobo,
              paymentMethod: pay.method,
              priceMode,
              customerId: pay.customerId,
            },
            true,
        );
        await rememberSale(db, summarise(localId, queuedReceipt, true, cashier.id));
        setReceiptMeta({ localId, mode: "sale", printedAt: null, returned: null });
        setReceipt(queuedReceipt);
        setPayOpen(false);
        setSubmitting(false);
        closeTicket(saleTicketId);
        focusScan();
      }
    },
    [
      resolved,
      priceMode,
      orderDiscountKobo,
      totals,
      stock,
      buildReceipt,
      closeTicket,
      focusScan,
      active.id,
      cashier.id,
    ],
  );

  const canCharge = cart.length > 0 && !stockBlocked && totals.totalKobo > 0;
  const openCharge = useCallback(() => {
    if (!canCharge) return;
    setPayError(null);
    setPayOpen(true);
    setCartOpen(false);
  }, [canCharge]);
  useEffect(() => {
    shortcuts.current = { newCustomer, charge: openCharge };
  }, [newCustomer, openCharge]);

  const waiting = tickets.filter(
    (t) => t.id !== active.id && t.cart.length > 0,
  ).length;

  // ── First-run splash ─────────────────────────────────────────────────────────
  if (!ready && firstLoad) {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-navy-950 text-white">
        <RefreshCw
          className="h-7 w-7 animate-spin text-brand-400"
          aria-hidden
        />
        <p className="text-sm text-white/70">Setting up your products…</p>
        {download && download.total > 0 && (
          <div className="w-72 text-center">
            <div className="h-2 overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-brand-500 transition-[width] duration-300"
                style={{ width: `${Math.min(100, Math.round((download.done / download.total) * 100))}%` }}
              />
            </div>
            <p className="mt-2 text-xs text-white/60">
              {download.done.toLocaleString("en-NG")} of {download.total.toLocaleString("en-NG")} products. Only the
              first time on this computer.
            </p>
          </div>
        )}
      </main>
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  return (
    <>
      <div
        data-theme={theme}
        className="flex h-dvh flex-col overflow-hidden bg-canvas text-ink-900"
      >
        {/* ── Top bar ─────────────────────────────────────────────────────────── */}
        <header className="texture-waves flex h-16 shrink-0 items-center gap-2 bg-navy-950 px-3 text-white sm:gap-3 sm:px-4">
          <div className="hidden min-w-0 items-center gap-2.5 sm:flex">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sell-600 text-sm font-bold">
              {org.name.charAt(0).toUpperCase()}
            </div>
            <div className="hidden min-w-0 leading-tight lg:block">
              <p className="truncate text-sm font-bold">{org.name}</p>
              <p className="truncate text-[11px] text-white/60">
                {branch.name}
                {department ? (
                  <span
                    className={`ml-1.5 rounded px-1.5 py-0.5 text-[10px] font-bold text-white ${
                      department === "PHARMACY" ? "bg-good-700" : "bg-navy-600"
                    }`}
                  >
                    {department === "PHARMACY" ? "Pharmacy" : "Supermarket"}
                  </span>
                ) : null}
              </p>
            </div>
          </div>

          {/* Who is on this till: big enough to read from across the counter. */}
          <div
            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-2xl bg-white/10 py-1.5 pl-1.5 pr-3.5 ring-1 ring-white/15 sm:flex-none"
            title={`Signed in as ${cashier.name}`}
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-500 text-sm font-black text-white shadow-[0_4px_12px_-4px_rgb(0_0_0/0.5)]">
              {initialsOf(cashier.name)}
            </span>
            <span className="min-w-0 leading-tight">
              <span className="block whitespace-nowrap text-[10px] font-bold uppercase tracking-[0.12em] text-brand-300">On the till</span>
              <span className="block truncate text-base font-extrabold sm:max-w-[14rem] sm:text-lg">
                {cashier.name}
              </span>
            </span>
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            <SyncPill
              online={online}
              syncing={syncing}
              error={syncError}
              queued={queuedCount}
            />
            <Clock timezone={org.timezone} />
            <button
              type="button"
              onClick={() => setMySalesOpen(true)}
              className="flex h-9 items-center gap-1.5 rounded-lg bg-white/10 px-3 text-xs font-semibold text-white transition hover:bg-white/20"
              title="See your sales and receipts (F4). Works offline."
            >
              <ReceiptText className="h-4 w-4" aria-hidden />
              <span className="hidden sm:inline">My sales</span>
              <kbd className="hidden rounded bg-white/15 px-1 text-[10px] font-bold lg:inline">F4</kbd>
            </button>

            {/* Everything used now and then sits in one menu, grouped. */}
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => setMenuOpen((v) => !v)}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                className={`flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-white transition ${
                  menuOpen ? "bg-white/25" : "bg-white/10 hover:bg-white/20"
                }`}
              >
                <Menu className="h-4 w-4" aria-hidden />
                <span className="hidden sm:inline">Menu</span>
                <ChevronDown className={`hidden h-3.5 w-3.5 transition sm:block ${menuOpen ? "rotate-180" : ""}`} aria-hidden />
              </button>
              {menuOpen ? (
                <div
                  role="menu"
                  className="absolute right-0 top-11 z-40 w-72 overflow-hidden rounded-2xl bg-surface py-1.5 text-ink-900 shadow-[0_24px_48px_-12px_rgb(0_0_0/0.45)] ring-1 ring-hairline"
                >
                  {permissions.createProduct || permissions.receiveGoods ? (
                    <MenuGroup label="Stock">
                      {permissions.createProduct ? (
                        <MenuItem
                          icon={<PackagePlus className="h-4 w-4" />}
                          label="New product"
                          hint="Works without internet"
                          onClick={() => {
                            setMenuOpen(false);
                            setNewProductOpen(true);
                          }}
                        />
                      ) : null}
                      {permissions.receiveGoods ? (
                        <MenuItem
                          icon={<Truck className="h-4 w-4" />}
                          label="Receive goods"
                          hint="Record a supplier delivery. Works without internet"
                          onClick={() => {
                            setMenuOpen(false);
                            setReceiveOpen(true);
                          }}
                        />
                      ) : null}
                    </MenuGroup>
                  ) : null}
                  <MenuGroup label="This till">
                    <MenuItem
                      icon={<RefreshCw className={`h-4 w-4 ${reloading ? "animate-spin" : ""}`} />}
                      label={reloading ? "Reloading…" : "Reload products and prices"}
                      hint="Get the latest from the back office now"
                      disabled={reloading}
                      onClick={() => {
                        setMenuOpen(false);
                        void reloadTill();
                      }}
                    />
                    <MenuItem
                      icon={theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                      label={theme === "dark" ? "Light mode" : "Dark mode"}
                      onClick={() => {
                        setMenuOpen(false);
                        toggleTheme();
                      }}
                    />
                    <div className="px-3 py-1">
                      <InstallAppButton tone="light" />
                    </div>
                  </MenuGroup>
                  <MenuGroup label="Leave" last>
                    <MenuItem
                      icon={<LogOut className="h-4 w-4" />}
                      label="Exit to back office"
                      hint="Needs internet"
                      onClick={() => {
                        setMenuOpen(false);
                        router.push("/dashboard");
                      }}
                    />
                  </MenuGroup>
                </div>
              ) : null}
            </div>

            <button
              type="button"
              onClick={onSignOut}
              title="Sign out so the next person can sign in. Works without internet."
              className="flex h-9 items-center gap-1.5 rounded-lg bg-white/10 px-3 text-xs font-semibold text-white transition hover:bg-white/20"
            >
              <Lock className="h-4 w-4" aria-hidden />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </header>

        {download && download.done < download.total && (
          <div className="shrink-0 border-b border-navy-100 bg-navy-50 px-3 py-2 text-sm text-navy-800 sm:px-4">
            <div className="flex items-center justify-between gap-3">
              <span className="font-semibold">
                Downloading products to this till: {download.done.toLocaleString("en-NG")} of{" "}
                {download.total.toLocaleString("en-NG")}
              </span>
              <span className="text-xs">Only the first time. After this, only changes come down.</span>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-navy-100">
              <div
                className="h-full rounded-full bg-navy-600 transition-[width] duration-300"
                style={{ width: `${Math.round((download.done / download.total) * 100)}%` }}
              />
            </div>
          </div>
        )}

        {clockOff && (
          <div className="shrink-0 border-b border-warn-200 bg-warn-50 px-3 py-2 text-sm text-warn-700 sm:px-4">
            <p>
              <span className="font-semibold">This computer&apos;s date or time is wrong.</span> It shows{" "}
              {new Date(clockOff.here).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })}, but the real time is{" "}
              {new Date(clockOff.real).toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" })}.
              Sales are still recorded at the right time. To fix it in Windows: Settings, then Time &amp; language,
              then Date &amp; time, and turn on <span className="font-semibold">Set time automatically</span>.
            </p>
          </div>
        )}

        {(stuck.length > 0 || signInNeeded) && (
          <div className="shrink-0 space-y-1 border-b border-warn-200 bg-warn-50 px-3 py-2 text-sm text-warn-700 sm:px-4">
            {signInNeeded && queuedCount > 0 && (
              <p className="font-semibold">
                Your sign-in has expired. {queuedCount} sale{queuedCount === 1 ? " is" : "s are"} saved on this device
                and will be sent as soon as you sign in again. Keep selling; nothing is lost.
              </p>
            )}
            {stuck.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <p className="min-w-0 flex-1">
                  <span className="font-semibold">
                    {stuck.length} offline sale{stuck.length === 1 ? "" : "s"} couldn&apos;t be sent.
                  </span>{" "}
                  {stuck[0].stuck}
                  {stuck.length > 1 ? " (and others)" : ""} They are kept safe on this device. Ask a manager to fix
                  this, then try again.
                </p>
                <button
                  type="button"
                  className="btn btn-sm btn-outline shrink-0"
                  onClick={async () => {
                    const db = dbRef.current;
                    if (!db) return;
                    await retryStuck(db);
                    setStuck([]);
                    setQueuedCount(await queueCount(db));
                    window.dispatchEvent(new Event("online"));
                  }}
                >
                  Try again
                </button>
              </div>
            )}
          </div>
        )}

        {/* ── Customers being served ──────────────────────────────────────────── */}
        <div className="relative flex shrink-0 items-center gap-2 border-b border-hairline bg-surface px-3 py-2 sm:px-4">
          {tickets.length > 3 ? (
            <button
              type="button"
              onClick={() => tabStripRef.current?.scrollBy({ left: -240, behavior: "smooth" })}
              className="btn btn-ghost btn-sm shrink-0 px-1.5"
              aria-label="Scroll customers left"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden />
            </button>
          ) : null}
          <div
            ref={tabStripRef}
            className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {tickets.map((t) => {
              const isActive = t.id === active.id;
              const count = round3(t.cart.reduce((n, l) => n + l.quantity, 0));
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => switchTo(t.id)}
                  aria-pressed={isActive}
                  className={`flex shrink-0 items-center gap-2 rounded-xl border px-3 py-1.5 text-left transition ${
                    isActive
                      ? "border-navy-700 bg-navy-700 text-white shadow-[var(--shadow-card)]"
                      : t.cart.length > 0
                        ? "border-brand-300 bg-brand-50 text-ink-900 hover:border-brand-500"
                        : "border-hairline bg-surface text-ink-600 hover:border-ink-300"
                  }`}
                >
                  {isActive ? (
                    <UserRound className="h-4 w-4 shrink-0" aria-hidden />
                  ) : t.cart.length > 0 ? (
                    <PauseCircle
                      className="h-4 w-4 shrink-0 text-brand-700"
                      aria-hidden
                    />
                  ) : (
                    <UserRound className="h-4 w-4 shrink-0" aria-hidden />
                  )}
                  <span className="max-w-[9rem] truncate text-sm font-bold">
                    {t.label || "Customer"}
                  </span>
                  <span
                    className={`rounded-md px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${
                      isActive ? "bg-white/20" : "bg-ink-100 text-ink-700"
                    }`}
                  >
                    {fmtQty(count)}
                  </span>
                </button>
              );
            })}
          </div>
          {tickets.length > 3 ? (
            <button
              type="button"
              onClick={() => tabStripRef.current?.scrollBy({ left: 240, behavior: "smooth" })}
              className="btn btn-ghost btn-sm shrink-0 px-1.5"
              aria-label="Scroll customers right"
            >
              <ChevronRight className="h-4 w-4" aria-hidden />
            </button>
          ) : null}
          {tickets.length > 1 ? (
            <button
              type="button"
              onClick={() => setShowAllTickets((v) => !v)}
              aria-expanded={showAllTickets}
              className="btn btn-outline btn-sm shrink-0"
              title="See every customer you're holding (F3)"
            >
              <Users className="h-4 w-4" aria-hidden />
              <span className="tabular-nums">{tickets.length}</span>
              <span className="hidden lg:inline">customers</span>
            </button>
          ) : null}
          <button
            type="button"
            onClick={newCustomer}
            className="btn btn-primary btn-sm shrink-0"
            title="Serve the next customer while this one waits (F2)"
          >
            <Plus className="h-4 w-4" aria-hidden />
            <span className="hidden sm:inline">Next customer</span>
            <kbd className="hidden rounded bg-white/20 px-1 text-[10px] font-bold md:inline">
              F2
            </kbd>
          </button>
        </div>

        {showAllTickets ? (
          <AllCustomersPanel
            tickets={tickets}
            activeId={active.id}
            productsById={productsById}
            onPick={(id) => {
              switchTo(id);
              setShowAllTickets(false);
            }}
            onClose={() => setShowAllTickets(false)}
          />
        ) : null}

        {/* ── Body ────────────────────────────────────────────────────────────── */}
        <div className="flex min-h-0 flex-1">
          {/* Products */}
          <section className="flex min-w-0 flex-1 flex-col">
            <div className="shrink-0 bg-surface px-3 pt-3 sm:px-4">
              <label className="relative block">
                <ScanLine
                  className="pointer-events-none absolute left-4 top-1/2 h-6 w-6 -translate-y-1/2 text-navy-700"
                  aria-hidden
                />
                <input
                  ref={scanRef}
                  onFocus={() => setScanReady(true)}
                  onBlur={() => setScanReady(false)}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      onScanEnter();
                    }
                  }}
                  placeholder="Scan a barcode, or type a product name"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  aria-label="Scan or search products"
                  className="h-14 w-full rounded-2xl border-2 border-navy-100 bg-navy-50/50 pl-14 pr-44 text-lg font-medium outline-none transition placeholder:font-normal placeholder:text-ink-400 focus:border-navy-600 focus:bg-surface"
                />
                {/* Is a scan going to land? Green when this box has the keyboard. */}
                {!search ? (
                  <button
                    type="button"
                    onClick={focusScan}
                    className={`absolute right-3 top-1/2 hidden -translate-y-1/2 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold transition sm:inline-flex ${
                      scanReady ? "bg-good-50 text-good-700" : "bg-brand-50 text-brand-800 hover:bg-brand-100"
                    }`}
                    title={scanReady ? "Scan a barcode now" : "Click to get ready to scan"}
                  >
                    <span className="relative flex size-2">
                      {scanReady ? (
                        <span className="absolute inline-flex size-full animate-ping rounded-full bg-good-500 opacity-60" />
                      ) : null}
                      <span className={`relative inline-flex size-2 rounded-full ${scanReady ? "bg-good-700" : "bg-brand-500"}`} />
                    </span>
                    {scanReady ? "Ready to scan" : "Click to scan"}
                  </button>
                ) : null}
                {search && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearch("");
                      focusScan();
                    }}
                    aria-label="Clear search"
                    className="absolute right-3 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-ink-500 hover:bg-canvas"
                  >
                    <X className="h-5 w-5" aria-hidden />
                  </button>
                )}
              </label>

              <div className="-mx-1 mt-3 flex gap-1.5 overflow-x-auto px-1 pb-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                <CategoryChip
                  label="All products"
                  active={activeCategory === null}
                  onClick={() => setActiveCategory(null)}
                />
                {categoryChips.map((c) => (
                  <CategoryChip
                    key={c.id}
                    label={c.name}
                    color={c.color}
                    active={activeCategory === c.id}
                    onClick={() =>
                      setActiveCategory((cur) => (cur === c.id ? null : c.id))
                    }
                  />
                ))}
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto border-t border-hairline px-3 py-3 sm:px-4">
              {visible.length === 0 ? (
                <EmptyGrid hasProducts={products.length > 0} query={search} />
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
                    {visible.map((p) => (
                      <ProductTile
                        key={p.id}
                        product={p}
                        available={stock.get(p.id) ?? 0}
                        inCart={inCart.get(p.id) ?? 0}
                        allowNegative={false}
                        onPick={pickProduct}
                      />
                    ))}
                  </div>
                  {browsing && filtered.length > visible.length && (
                    <p className="mt-4 text-center text-xs text-ink-500">
                      Showing {visible.length} of {filtered.length}. Scan or
                      search to find the rest.
                    </p>
                  )}
                </>
              )}
            </div>

            {/* Shortcuts, always in view on a computer. */}
            <div className="hidden shrink-0 items-center gap-4 border-t border-hairline bg-surface px-4 py-2 text-[11px] text-ink-500 lg:flex">
              <Shortcut k="Scan" label="adds the item" />
              <Shortcut k="Enter" label="adds the only match" />
              <Shortcut k="F2" label="next customer" />
              <Shortcut k="F3" label="all customers" />
              <Shortcut k="F4" label="my sales" />
              <Shortcut k="F8" label="charge" />
              <Shortcut k="Esc" label="close" />
              <span className="ml-auto">
                {visible.length} of {filtered.length} products shown
              </span>
            </div>
          </section>

          {/* Basket — tablet and desktop */}
          <aside className="hidden w-[420px] shrink-0 flex-col border-l border-hairline bg-surface lg:flex">
            {renderCartPanel(false)}
          </aside>
        </div>

        {/* Phone: basket bar */}
        <div className="shrink-0 border-t border-hairline bg-surface p-3 lg:hidden">
          <button
            type="button"
            onClick={() => setCartOpen(true)}
            className="btn btn-sell btn-lg flex w-full items-center justify-between"
          >
            <span className="flex items-center gap-2">
              <ShoppingCart className="h-5 w-5" aria-hidden />
              {active.label || "Customer"} · {fmtQty(itemCount)}{" "}
              {itemCount === 1 ? "item" : "items"}
            </span>
            <span className="tabular-nums">
              {formatNaira(totals.totalKobo)}
            </span>
          </button>
        </div>

        {cartOpen && (
          <div className="fixed inset-0 z-40 flex flex-col bg-surface lg:hidden">
            <div className="flex h-14 shrink-0 items-center justify-between border-b border-hairline px-4">
              <p className="font-bold">{active.label || "Customer"}</p>
              <button
                type="button"
                onClick={() => setCartOpen(false)}
                className="rounded-lg p-1.5 text-ink-500 hover:bg-canvas"
                aria-label="Close basket"
              >
                <X className="h-5 w-5" aria-hidden />
              </button>
            </div>
            {renderCartPanel(true)}
          </div>
        )}

        {stockAlert && (
          <div className="fixed inset-x-0 top-20 z-40 flex justify-center px-3" role="alert">
            <div className="animate-slide-up flex w-full max-w-md items-start gap-3 rounded-2xl bg-white p-4 shadow-2xl ring-2 ring-bad-500">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-bad-50 text-bad-700">
                <Ban className="h-5 w-5" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-base font-extrabold text-bad-700">{stockAlert.title}</p>
                <p className="mt-0.5 text-sm text-ink-700">{stockAlert.body}</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setStockAlert(null);
                  focusScan();
                }}
                className="rounded-full p-1 text-ink-400 hover:bg-ink-100 hover:text-ink-700"
                aria-label="Close"
              >
                <X className="h-5 w-5" aria-hidden />
              </button>
            </div>
          </div>
        )}

        {newProductOpen && (
          <NewProductSheet
            categories={bootstrap.categories}
            departmentsEnabled={Boolean(settings.departmentsEnabled)}
            fixedDepartment={cashier.department}
            seeCost={Boolean(permissions.seeCost)}
            online={online}
            onClose={() => {
              setNewProductOpen(false);
              focusScan();
            }}
            onSave={saveNewProduct}
          />
        )}

        {receiveOpen && (
          <div className="fixed inset-0 z-50 overflow-y-auto bg-canvas" role="dialog" aria-modal="true" aria-labelledby="receive-title">
            <div className="texture-waves sticky top-0 z-30 flex h-14 items-center gap-3 bg-navy-950 px-4 text-white">
              <Truck className="h-5 w-5" aria-hidden />
              <h2 id="receive-title" className="text-base font-extrabold">Receive goods</h2>
              <span className="hidden text-xs text-white/60 sm:inline">
                {branch.name} · recorded by {cashier.name}
              </span>
              <button
                type="button"
                onClick={() => {
                  setReceiveOpen(false);
                  focusScan();
                }}
                className="ml-auto rounded-lg bg-white/10 p-2 hover:bg-white/20"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mx-auto max-w-4xl px-3 py-4 sm:px-6">
              {(bootstrap.suppliers ?? []).length === 0 ? (
                <div className="card card-pad text-sm text-ink-700">
                  <p className="font-bold text-ink-950">No suppliers yet</p>
                  <p className="mt-1">
                    Add your suppliers on the Suppliers page first (that needs internet once). Then you can record their
                    deliveries here, with or without internet.
                  </p>
                </div>
              ) : (
                <NewPurchaseClient
                  local={localPicker}
                  onSave={saveDelivery}
                  onCancel={() => {
                    setReceiveOpen(false);
                    focusScan();
                  }}
                  banner={
                    !online ? (
                      <div className="card mb-4 flex items-start gap-2 border-navy-100 bg-navy-50 px-4 py-3 text-sm text-navy-800">
                        <WifiOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                        <span>
                          No internet. The delivery is saved on this computer, the stock goes up here at once, and it
                          is sent to the system in your name when the internet is back.
                        </span>
                      </div>
                    ) : null
                  }
                  suppliers={bootstrap.suppliers ?? []}
                  branches={[{ id: branch.id, name: branch.name, code: "" }]}
                  products={[]}
                  defaultBranchId={branch.id}
                  multiBranch={false}
                  canPay={Boolean(permissions.payPurchase)}
                  timezone={org.timezone}
                />
              )}
            </div>
          </div>
        )}

        {stuckDeliveries.length > 0 && (
          <div className="fixed inset-x-0 top-20 z-30 flex justify-center px-3">
            <div className="max-w-md rounded-2xl bg-white p-3 text-sm shadow-xl ring-2 ring-warn-500">
              <p className="font-bold text-ink-950">
                {stuckDeliveries.length === 1 ? "A delivery recorded offline" : `${stuckDeliveries.length} deliveries recorded offline`}{" "}
                couldn&apos;t be saved
              </p>
              {stuckDeliveries.slice(0, 3).map((d) => (
                <p key={d.id} className="mt-0.5 text-ink-700">
                  <span className="font-semibold">{d.summary.supplier}:</span> {d.stuck}
                </p>
              ))}
              <p className="mt-1 text-xs text-ink-500">It stays on this computer. Ask an admin to check it.</p>
            </div>
          </div>
        )}

        {stuckProducts.length > 0 && (
          <div className="fixed inset-x-0 bottom-24 z-30 flex justify-center px-3 lg:bottom-6">
            <div className="max-w-md rounded-2xl bg-white p-3 text-sm shadow-xl ring-2 ring-warn-500">
              <p className="font-bold text-ink-950">
                {stuckProducts.length === 1 ? "A product added offline" : `${stuckProducts.length} products added offline`} couldn&apos;t be saved
              </p>
              {stuckProducts.slice(0, 3).map((p) => (
                <p key={p.id} className="mt-0.5 text-ink-700">
                  <span className="font-semibold">{p.product.name}:</span> {p.stuck}
                </p>
              ))}
              <p className="mt-1 text-xs text-ink-500">
                It stays on this computer and its sales are kept. Ask an admin to fix it on the Products page.
              </p>
            </div>
          </div>
        )}

        {flash && (
          <div className="pointer-events-none fixed bottom-24 left-1/2 z-30 -translate-x-1/2 lg:bottom-6 lg:left-[calc(50%-210px)]">
            <div className="animate-slide-up rounded-full bg-navy-950 px-4 py-2 text-sm font-semibold text-white shadow-lg">
              {flash}
            </div>
          </div>
        )}

        {payOpen && (
          <PayDialog
            totalKobo={totals.totalKobo}
            canCredit={permissions.creditSale}
            requireCustomerForCredit={settings.requireCustomerForCredit}
            submitting={submitting}
            error={payError}
            onCancel={() => {
              if (submitting) return;
              setPayOpen(false);
              setPayError(null);
              focusScan();
            }}
            onComplete={completeSale}
          />
        )}
      </div>

      {/* Outside the themed area on purpose: a receipt is printed on white paper
          whatever colour the screen is. */}
      <ChangeConfirm />
      {mySalesOpen && !receipt && (
        <MySalesPanel
          cashier={cashier}
          seeEveryone={permissions.reprint}
          timezone={org.timezone}
          load={loadRecent}
          onOpen={(sale) => {
            setReceiptMeta({
              localId: sale.localId,
              mode: "view",
              printedAt: sale.printedAt ?? null,
              returned: sale.returnedAt ? { at: sale.returnedAt, by: sale.returnedBy ?? null } : null,
              partReturn:
                (sale.partReturnedKobo ?? 0) > 0 ? { kobo: sale.partReturnedKobo ?? 0, totalNowKobo: sale.totalKobo } : null,
            });
            setReceipt(sale.receipt ?? receiptFromSummary(sale));
          }}
          onClose={() => {
            setMySalesOpen(false);
            focusScan();
          }}
        />
      )}
      {receipt && (
        <Receipt
          key={receiptMeta?.localId ?? "receipt"}
          data={receipt}
          org={org}
          branch={branch}
          settings={settings}
          design={settings.receiptDesign}
          mode={receiptMeta?.mode ?? "sale"}
          printedAt={receiptMeta?.printedAt ?? null}
          canReprint={permissions.reprint}
          canReturn={Boolean(permissions.returnSale)}
          returned={receiptMeta?.returned ?? null}
          partReturn={receiptMeta?.partReturn ?? null}
          onReturn={async (reason) => {
            if (!receiptMeta) return "Nothing to return.";
            if (typeof navigator !== "undefined" && !navigator.onLine) {
              return "Returning a receipt needs the internet, so the stock is updated everywhere. Try again when you're back online.";
            }
            try {
              const res = await fetch("/api/pos/return", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ localId: receiptMeta.localId, reason }),
              });
              const body = (await res.json().catch(() => ({}))) as {
                error?: string;
                returned?: { voidedAt: string; voidedByName: string };
              };
              if (!res.ok) return body.error ?? "Couldn't return this receipt. Try again.";
              const at = body.returned?.voidedAt ?? new Date().toISOString();
              const by = body.returned?.voidedByName ?? cashier.name;
              if (dbRef.current) await applyReturned(dbRef.current, [{ localId: receiptMeta.localId, at, by }]);
              setReceiptMeta({ ...receiptMeta, returned: { at, by } });
              flashMessage("Receipt returned. The goods are back in stock.");
              // Pull the new stock figures straight away.
              void syncNowRef.current().catch(() => {});
              return null;
            } catch {
              return "Couldn't reach the server. Check the internet and try again.";
            }
          }}
          onPrinted={() => {
            const db = dbRef.current;
            if (db && receiptMeta) void markPrinted(db, receiptMeta.localId);
          }}
          onClose={() => {
            setReceipt(null);
            setReceiptMeta(null);
            focusScan();
          }}
        />
      )}
    </>
  );

  // Rendered inline (not a child component) so inputs keep focus across
  // re-renders and the markup is shared by the desktop column and phone sheet.
  function renderCartPanel(inSheet: boolean) {
    return (
      <>
        {/* Who this basket belongs to */}
        <div className="shrink-0 border-b border-hairline px-4 py-3">
          <div className="flex items-center gap-2">
            <label className="relative min-w-0 flex-1">
              <UserRound
                className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400"
                aria-hidden
              />
              <input
                value={active.label}
                onChange={(e) => renameActive(e.target.value)}
                onFocus={(e) => e.target.select()}
                placeholder="Customer name (optional)"
                aria-label="Customer name"
                className="h-9 w-full rounded-lg border border-transparent bg-canvas pl-8 pr-2 text-sm font-bold outline-none transition hover:border-hairline focus:border-navy-600 focus:bg-surface"
              />
            </label>
            {cart.length > 0 && (
              <button
                type="button"
                onClick={clearSale}
                className="shrink-0 rounded-lg px-2 py-1.5 text-xs font-semibold text-ink-500 transition hover:bg-bad-50 hover:text-bad-700"
              >
                Clear
              </button>
            )}
            {tickets.length > 1 && (
              <button
                type="button"
                onClick={async () => {
                  if (
                    cart.length > 0 &&
                    !(await confirmAction({
                      title: `Remove ${active.label || "this customer"}?`,
                      body: "Their basket will be cleared. Use this when a customer leaves without buying.",
                      confirmLabel: "Remove",
                      danger: true,
                    }))
                  )
                    return;
                  closeTicket(active.id);
                  focusScan();
                }}
                className="shrink-0 rounded-lg p-1.5 text-ink-400 transition hover:bg-bad-50 hover:text-bad-700"
                aria-label="Remove this customer"
                title="Customer left without buying"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            )}
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <p className="text-[11px] leading-snug text-ink-500">
              Tap a product for one piece, or the <strong className="text-brand-800">wholesale</strong>,{" "}
              <strong className="text-good-700">pack</strong>, bag or carton box underneath it.
            </p>
            {waiting > 0 && (
              <span className="rounded-full bg-brand-50 px-2.5 py-1 text-[11px] font-bold text-brand-800">
                {waiting} waiting
              </span>
            )}
          </div>
        </div>

        {/* Column labels */}
        {cart.length > 0 && (
          <div className="flex shrink-0 items-center justify-between bg-canvas px-4 py-1.5 text-[11px] font-bold uppercase tracking-wider text-ink-500">
            <span>
              {cart.length} {cart.length === 1 ? "product" : "products"} ·{" "}
              {fmtQty(itemCount)} {itemCount === 1 ? "item" : "items"}
            </span>
            <span>Amount</span>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto">
          {cart.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
              <div className="grid h-14 w-14 place-items-center rounded-2xl bg-navy-50">
                <ScanLine className="h-7 w-7 text-navy-600" aria-hidden />
              </div>
              <p className="text-base font-bold text-ink-900">
                Ready for {active.label || "the next customer"}
              </p>
              <p className="text-sm leading-relaxed text-ink-500">
                Scan an item or tap a product. If this customer has to step
                away, press{" "}
                <strong className="text-ink-700">Next customer</strong> and
                serve the next person.
              </p>
              <div className="mt-2 flex flex-wrap justify-center gap-2 text-[11px] text-ink-500">
                <span className="inline-flex items-center gap-1">
                  <Keyboard className="h-3.5 w-3.5" aria-hidden />
                  <kbd className="rounded border border-hairline bg-canvas px-1 font-bold">
                    F2
                  </kbd>{" "}
                  next customer
                </span>
                <span className="inline-flex items-center gap-1">
                  <kbd className="rounded border border-hairline bg-canvas px-1 font-bold">
                    F8
                  </kbd>{" "}
                  charge
                </span>
              </div>
            </div>
          ) : (
            <ul className="divide-y divide-hairline">
              {resolved.map((r) => (
                <CartRow
                  key={r.line.key}
                  resolved={r}
                  highlight={r.line.key === lastKey}
                  onInc={() => setQty(r.line.key, r.line.quantity + 1)}
                  onDec={() => setQty(r.line.key, r.line.quantity - 1)}
                  onSet={(q) => setQty(r.line.key, q)}
                  onRemove={() => removeLine(r.line.key)}
                  onDone={focusScan}
                />
              ))}
            </ul>
          )}
        </div>

        {/* Totals and charge */}
        <div className="shrink-0 border-t border-hairline bg-surface p-4">
          {permissions.discount && cart.length > 0 && (
            <label className="mb-3 flex items-center justify-between gap-3 text-sm">
              <span className="font-medium text-ink-600">Discount (₦)</span>
              <input
                inputMode="decimal"
                value={orderDiscountInput}
                onChange={(e) => setOrderDiscountInput(e.target.value)}
                placeholder="0"
                className="h-9 w-32 rounded-lg border border-hairline bg-canvas px-3 text-right font-semibold tabular-nums outline-none focus:border-navy-600"
              />
            </label>
          )}

          <dl className="space-y-1 text-sm">
            <div className="flex justify-between">
              <dt className="text-ink-500">Subtotal</dt>
              <dd className="font-semibold tabular-nums">
                {formatNaira(totals.subtotalKobo)}
              </dd>
            </div>
            {totals.discountKobo > 0 && (
              <div className="flex justify-between text-bad-700">
                <dt>Discount</dt>
                <dd className="font-semibold tabular-nums">
                  −{formatNaira(totals.discountKobo)}
                </dd>
              </div>
            )}
            {settings.vatEnabled && totals.taxKobo > 0 && (
              <div className="flex justify-between">
                <dt className="text-ink-500">
                  VAT{" "}
                  {(settings.vatBasisPoints / 100).toFixed(
                    settings.vatBasisPoints % 100 ? 1 : 0,
                  )}
                  %{settings.vatInclusive ? " (incl.)" : ""}
                </dt>
                <dd className="font-semibold tabular-nums">
                  {formatNaira(totals.taxKobo)}
                </dd>
              </div>
            )}
          </dl>

          <div className="texture-waves mt-3 flex items-end justify-between rounded-2xl bg-navy-950 px-4 py-3 text-white [@media(max-height:800px)]:hidden">
            <span className="text-sm font-semibold text-white/70">
              Total to pay
            </span>
            <span className="text-3xl font-bold tabular-nums tracking-tight">
              {formatNaira(totals.totalKobo)}
            </span>
          </div>

          {stockBlocked && (
            <p className="mt-2 text-xs font-medium text-bad-700">
              Not enough stock for one or more items. Reduce the quantity
              or remove the item. Lines in red are over what is in stock.
            </p>
          )}

          <button
            type="button"
            onClick={() => {
              openCharge();
              if (inSheet) setCartOpen(false);
            }}
            disabled={!canCharge}
            className="btn btn-sell btn-lg mt-3 h-14 w-full text-lg disabled:opacity-40"
          >
            Charge {formatNaira(totals.totalKobo)}
            <kbd className="ml-1 hidden rounded bg-white/20 px-1.5 text-xs font-bold md:inline">
              F8
            </kbd>
          </button>
        </div>
      </>
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Small presentational pieces
// ─────────────────────────────────────────────────────────────────────────────

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function SyncPill({
  online,
  syncing,
  error,
  queued,
}: {
  online: boolean;
  syncing: boolean;
  error: string | null;
  queued: number;
}) {
  if (!online) {
    return (
      <span className="flex items-center gap-1.5 rounded-full bg-brand-500 px-2.5 py-1 text-[11px] font-bold text-ink-950">
        <WifiOff className="h-3.5 w-3.5" aria-hidden />
        Offline{queued > 0 ? ` · ${queued} to send` : ""}
      </span>
    );
  }
  if (queued > 0) {
    return (
      <span className="flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-white/85">
        <RefreshCw
          className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`}
          aria-hidden
        />
        Sending {queued}
      </span>
    );
  }
  return (
    <span
      className="flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-white/75"
      title={error ?? "Up to date"}
    >
      <span
        className={`h-2 w-2 rounded-full ${error ? "bg-bad-500" : "bg-good-500"}`}
        aria-hidden
      />
      <span className="hidden sm:inline">{error ? "Retrying" : "Online"}</span>
    </span>
  );
}

function Clock({ timezone }: { timezone: string }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    // The time in the page's HTML is the moment the server built it — and when
    // the till opens from its offline copy, that can be hours ago. Correct it
    // as soon as the page is live, then keep it ticking.
    const first = window.setTimeout(() => setNow(new Date()), 0);
    const id = window.setInterval(() => setNow(new Date()), 1000 * 30);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, []);
  const fmt = useMemo(
    () =>
      new Intl.DateTimeFormat("en-NG", {
        timeZone: timezone,
        hour: "2-digit",
        minute: "2-digit",
      }),
    [timezone],
  );
  return (
    // suppressHydrationWarning: the server's minute and the browser's minute
    // are allowed to differ here; the effect above settles it.
    <span
      suppressHydrationWarning
      className="hidden text-xs font-semibold tabular-nums text-white/60 sm:inline"
    >
      {fmt.format(now)}
    </span>
  );
}

function CategoryChip({
  label,
  color,
  active,
  onClick,
}: {
  label: string;
  color?: string | null;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3.5 py-1.5 text-sm font-semibold transition ${
        active
          ? "border-navy-700 bg-navy-700 text-white"
          : "border-hairline bg-surface text-ink-700 hover:border-navy-300"
      }`}
    >
      {color && (
        <span
          className="h-2 w-2 rounded-full"
          style={{ backgroundColor: color }}
          aria-hidden
        />
      )}
      {label}
    </button>
  );
}

/** Tile colours for products with no photo, picked from the name so each product keeps its colour. */
const TILE_TINTS = [
  "bg-navy-50 text-navy-700",
  "bg-brand-50 text-brand-700",
  "bg-sell-50 text-sell-700",
  "bg-good-50 text-good-700",
];

function ProductTile({
  product,
  available,
  inCart,
  allowNegative,
  onPick,
}: {
  product: StoredProduct;
  available: number;
  inCart: number;
  allowNegative: boolean;
  onPick: (p: StoredProduct, mode?: SellUnit | PriceMode) => void;
}) {
  const out = available <= 0 && !allowNegative;
  const low = !out && available <= 5;
  const tint =
    TILE_TINTS[
      [...product.name].reduce((n, c) => n + c.charCodeAt(0), 0) %
        TILE_TINTS.length
    ];
  const unit = product.unit || "pcs";
  // Wholesale, pack, roll, carton: whichever this product is sold by.
  const bulk = sellOptions(product).filter((o) => o.sellUnit !== "UNIT");
  const days = daysToExpiry(product.expiryDate);
  // A price changed in the last 7 days: the shelf label may still show the old one.
  const [now] = useState(() => Date.now());
  const newPrice = isNewPrice(product.priceChangedAt, now);

  return (
    <div
      className={`group relative flex flex-col rounded-2xl border bg-surface transition ${
        out ? "opacity-45" : "hover:-translate-y-0.5 hover:shadow-[var(--shadow-raised)]"
      } ${
        inCart > 0
          ? "border-navy-600 shadow-[0_0_0_3px_rgba(29,58,138,0.12)]"
          : "border-hairline shadow-[var(--shadow-card)] hover:border-navy-300"
      }`}
    >
      {/* Most of the tile adds one at RETAIL: a big, easy target. */}
      <button
        type="button"
        onClick={() => onPick(product, "UNIT")}
        disabled={out}
        className="flex flex-1 flex-col gap-2 rounded-2xl p-2.5 text-left active:scale-[0.98] disabled:cursor-not-allowed"
        aria-label={`Add ${product.name} at retail price`}
      >
        <div className="flex items-start gap-2.5">
          <div className="relative size-12 shrink-0 overflow-hidden rounded-xl">
            {product.imageThumb ? (
              // eslint-disable-next-line @next/next/no-img-element -- tiny inlined data-uri thumb, no network
              <img src={product.imageThumb} alt="" className="h-full w-full object-cover" draggable={false} />
            ) : (
              <div className={`flex h-full w-full items-center justify-center text-sm font-black ${tint}`}>
                {product.name.slice(0, 2).toUpperCase()}
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="line-clamp-2 text-[13px] font-semibold leading-snug text-ink-900">{product.name}</p>
            {newPrice ? (
              <span className="mt-0.5 inline-block rounded bg-sell-600 px-1.5 py-px text-[9.5px] font-black uppercase tracking-wide text-white">
                New price
              </span>
            ) : null}
            <p
              className={`mt-0.5 text-[11px] font-bold tabular-nums ${
                out ? "text-ink-500" : low ? "text-sell-600" : "text-good-700"
              }`}
            >
              {out ? "Out of stock" : `${fmtQty(available)} ${unit} left`}
              {!out && stockBreakdownText(available, product, unit) ? (
                <span className="block font-semibold text-navy-700">= {stockBreakdownText(available, product, unit)}</span>
              ) : null}
              {days !== null && days <= 30 ? (
                <span className={days < 0 ? " text-sell-700" : " text-brand-700"}>
                  {" · "}
                  {days < 0 ? "expired" : `exp. ${days}d`}
                </span>
              ) : null}
            </p>
          </div>
        </div>
        <p className="flex items-baseline gap-1 leading-none">
          <span className="text-lg font-extrabold tabular-nums text-ink-950">{formatNaira(product.sellingPriceKobo)}</span>
          <span className="text-[11px] font-medium text-ink-400">/ {unit}</span>
        </p>
      </button>

      {/* Wholesale, pack, carton, bag...: one chip each, under the price.
          Full name, the price of one, and what that comes to per piece, so
          the cashier can read it at a glance. Tap a chip to add one. */}
      {bulk.length > 0 ? (
        <div className="mt-auto px-2.5 pb-2.5">
          <div className={`grid gap-1.5 ${bulk.length === 1 ? "grid-cols-1" : "grid-cols-2"}`}>
            {bulk.map((o, i) => {
              const tone = unitTone(o.sellUnit, product);
              const own = o.sellUnit.startsWith("X:") ? o.name : null;
              const title = sellUnitTitle(o.sellUnit, own);
              // Per piece, to the nearest naira: easier to read at the counter.
              const each = Math.round(o.priceKobo / o.size / 100) * 100;
              const saves = product.sellingPriceKobo - each;
              // One chip alone, or the odd one out at the end, lies flat across the card.
              const wide = bulk.length === 1 || (bulk.length % 2 === 1 && i === bulk.length - 1);
              return (
                <button
                  key={o.sellUnit}
                  type="button"
                  onClick={() => onPick(product, o.sellUnit)}
                  disabled={out}
                  className={`group/chip relative min-w-0 overflow-hidden rounded-xl border pl-2.5 pr-2 text-left transition active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50 ${tone.chip} ${
                    wide ? "col-span-2 flex items-center gap-2 py-1.5" : "flex flex-col py-1.5"
                  }`}
                  aria-label={`Add ${product.name} by the ${sellUnitName(o.sellUnit, 1, own)}, ${o.size} ${unit} for ${formatNaira(o.priceKobo)}`}
                  title={`One ${sellUnitName(o.sellUnit, 1, own)} = ${o.size} ${unit} at ${formatNaira(each)} each`}
                >
                  <span className={`absolute inset-y-0 left-0 w-1 ${tone.dot}`} aria-hidden />
                  <span className={wide ? "min-w-0 flex-1" : "min-w-0"}>
                    <span className="block truncate text-[12px] font-extrabold leading-tight">{title}</span>
                    {wide ? null : (
                      <span className="block text-[14px] font-black leading-tight tabular-nums text-ink-950">
                        {formatNaira(o.priceKobo)}
                      </span>
                    )}
                    <span className="block truncate text-[10.5px] font-semibold tabular-nums text-ink-600">
                      {o.size} × {formatNaira(each)}
                      {wide && saves > 0 ? <span className="text-good-700"> · save {formatNaira(saves)}</span> : null}
                    </span>
                  </span>
                  {wide ? (
                    <>
                      <span className="shrink-0 text-[15px] font-black tabular-nums text-ink-950">{formatNaira(o.priceKobo)}</span>
                      <Plus className="size-4 shrink-0 opacity-60 transition group-hover/chip:opacity-100" aria-hidden />
                    </>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {inCart > 0 && (
        <span className="pointer-events-none absolute -right-1.5 -top-1.5 flex h-6 min-w-6 items-center justify-center rounded-full bg-navy-700 px-1.5 text-[11px] font-bold tabular-nums text-white shadow ring-2 ring-surface">
          {fmtQty(inCart)}
        </span>
      )}

    </div>
  );
}

function CartRow({
  resolved,
  highlight,
  onInc,
  onDec,
  onSet,
  onRemove,
  onDone,
}: {
  resolved: ResolvedLine;
  highlight: boolean;
  onInc: () => void;
  onDec: () => void;
  onSet: (q: number) => void;
  onRemove: () => void;
  onDone: () => void;
}) {
  // How it's sold (unit, wholesale, pack, roll, carton) is chosen on the
  // product card. The cart line only says what it is, plainly: no switches
  // here to tap by mistake.
  const { line, lineTotalKobo, over, available, sellUnit, size, units, unitPriceKobo, ownName } = resolved;
  const tone = unitTone(sellUnit, line.product);
  const bulk = sellUnit !== "UNIT";
  // What the cashier is typing. Kept apart from the real quantity so clearing
  // the box to type a new number doesn't delete the item halfway through.
  const [draft, setDraft] = useState<string | null>(null);
  const unit = line.product.unit || "pcs";

  function commit() {
    if (draft === null) return;
    const n = Number(draft.replace(/[^0-9.]/g, ""));
    if (Number.isFinite(n) && n > 0) onSet(n);
    setDraft(null);
  }

  return (
    <li
      className={`border-l-4 px-3.5 py-2 transition-colors duration-700 ${
        tone.bar
      } ${highlight ? "bg-navy-50" : over ? "bg-bad-50" : ""}`}
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold leading-snug text-ink-950">
            {line.product.name}
          </p>
          <ExpiryTag expiryDate={line.product.expiryDate} />
          {/* What this line is, in one line: "CARTON · 24 pcs · ₦6,500 each carton". */}
          <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-ink-600">
            {bulk ? (
              <span
                className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-black uppercase tracking-wide ${tone.on}`}
              >
                {sellUnitTitle(sellUnit, ownName)} of {size}
              </span>
            ) : null}
            <span className="tabular-nums">
              {formatNaira(unitPriceKobo)} each{bulk ? ` ${sellUnitName(sellUnit, 1, ownName)}` : ""}
            </span>
            {bulk ? (
              <span className="tabular-nums">
                · <span className="font-bold text-ink-900">{fmtQty(units)} {unit}</span> in all
              </span>
            ) : null}
          </p>
          {over ? (
            <p className="mt-0.5 text-xs font-bold text-bad-700">
              Only {fmtQty(available)} {unit} in stock
            </p>
          ) : null}
        </div>
        <button
          type="button"
          onClick={onRemove}
          className="-mr-1.5 -mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg text-ink-400 transition hover:bg-bad-50 hover:text-bad-700"
          aria-label={`Remove ${line.product.name}`}
        >
          <Trash2 className="h-[18px] w-[18px]" aria-hidden />
        </button>
      </div>

      <div className="mt-2 flex items-center justify-between gap-3">
        <div className="flex items-center rounded-xl border border-hairline bg-canvas p-1">
          <button
            type="button"
            onClick={onDec}
            className="flex h-10 w-10 items-center justify-center rounded-lg bg-surface text-ink-800 shadow-sm transition hover:bg-ink-50 active:scale-95"
            aria-label={`One less ${line.product.name}`}
          >
            <Minus className="h-4 w-4" aria-hidden />
          </button>
          <input
            inputMode="decimal"
            value={draft ?? fmtQty(line.quantity)}
            onFocus={(e) => {
              setDraft(fmtQty(line.quantity));
              e.target.select();
            }}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commit();
                (e.target as HTMLInputElement).blur();
                onDone();
              } else if (e.key === "Escape") {
                setDraft(null);
                (e.target as HTMLInputElement).blur();
              }
            }}
            className="h-10 w-14 bg-transparent text-center text-lg font-extrabold tabular-nums text-ink-950 outline-none"
            aria-label={`Quantity of ${line.product.name}`}
          />
          <button
            type="button"
            onClick={onInc}
            className="flex h-10 w-10 items-center justify-center rounded-lg bg-surface text-ink-800 shadow-sm transition hover:bg-ink-50 active:scale-95"
            aria-label={`One more ${line.product.name}`}
          >
            <Plus className="h-4 w-4" aria-hidden />
          </button>
        </div>
        <span className="text-sm font-semibold text-ink-500">
          {sellUnit === "UNIT" ? unit : sellUnitName(sellUnit, line.quantity, ownName)}
        </span>
        <span className="ml-auto text-lg font-extrabold tabular-nums text-ink-950">
          {formatNaira(lineTotalKobo)}
        </span>
      </div>
    </li>
  );
}

function EmptyGrid({
  hasProducts,
  query,
}: {
  hasProducts: boolean;
  query: string;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
      <Search className="h-8 w-8 text-ink-300" aria-hidden />
      <p className="text-sm text-ink-500">
        {!hasProducts
          ? "No products yet. Add some in the back office, then they'll appear here."
          : query
            ? `Nothing matches “${query.trim()}”.`
            : "No products in this category."}
      </p>
    </div>
  );
}

function fmtQty(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, "");
}


/** Whole days until a product's nearest expiry, or null when it has none. */
function daysToExpiry(expiryDate: string | null | undefined): number | null {
  if (!expiryDate) return null;
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  return Math.floor((new Date(expiryDate).getTime() - today.getTime()) / 86_400_000);
}

/** A small warning on a cart line when the item expires soon or has expired. */
function ExpiryTag({ expiryDate }: { expiryDate: string | null | undefined }) {
  const days = daysToExpiry(expiryDate);
  if (days === null || days > 30) return null;
  return (
    <p
      className={`mt-0.5 text-[11px] font-bold ${days < 0 ? "text-sell-700" : "text-brand-700"}`}
    >
      {days < 0 ? "Expired stock" : days === 0 ? "Expires today" : `Expires in ${days} day${days === 1 ? "" : "s"}`}
    </p>
  );
}

function Shortcut({ k, label }: { k: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <kbd className="rounded-md border border-hairline bg-canvas px-1.5 py-0.5 font-sans text-[10px] font-bold text-ink-700 shadow-[0_1px_0_rgba(0,0,0,0.06)]">
        {k}
      </kbd>
      {label}
    </span>
  );
}


/**
 * Every customer being held, as a grid: name, items, roughly what they owe
 * and how long they've been waiting. Tap one to serve them. Used when the
 * queue is longer than the tab strip can show.
 */
function AllCustomersPanel({
  tickets,
  activeId,
  productsById,
  onPick,
  onClose,
}: {
  tickets: Ticket[];
  activeId: string;
  productsById: Map<string, StoredProduct>;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  // When the list was opened: waiting times are read off this.
  const [now] = useState(() => Date.now());
  return (
    <div className="shrink-0 border-b border-hairline bg-canvas px-3 py-3 sm:px-4">
      <div className="mb-2 flex items-center justify-between">
        <p className="text-sm font-bold text-ink-900">
          {tickets.length} customers <span className="font-normal text-ink-500">· tap one to serve them</span>
        </p>
        <button type="button" onClick={onClose} className="btn btn-ghost btn-sm" aria-label="Close the list">
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <div className="grid max-h-[40vh] grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
        {tickets.map((t) => {
          const isActive = t.id === activeId;
          let items = 0;
          let totalKobo = 0;
          for (const l of t.cart) {
            const product = productsById.get(l.product.id) ?? l.product;
            const option = sellOption(product, toSellUnit(l.sellUnit)) ?? sellOption(product, "UNIT")!;
            items += l.quantity;
            totalKobo += Math.max(0, Math.round(option.priceKobo * l.quantity) - l.discountKobo);
          }
          const mins = Math.max(0, Math.floor((now - t.openedAt) / 60_000));
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => onPick(t.id)}
              className={`rounded-xl border p-2.5 text-left transition ${
                isActive
                  ? "border-navy-700 bg-navy-700 text-white"
                  : t.cart.length > 0
                    ? "border-brand-300 bg-surface hover:border-brand-500"
                    : "border-hairline bg-surface text-ink-600 hover:border-ink-300"
              }`}
            >
              <p className="truncate text-sm font-bold">{t.label || "Customer"}</p>
              <p className={`mt-0.5 text-xs tabular-nums ${isActive ? "text-white/80" : "text-ink-500"}`}>
                {t.cart.length === 0 ? "Empty" : `${fmtQty(round3(items))} ${round3(items) === 1 ? "item" : "items"} · ${formatNaira(totalKobo)}`}
              </p>
              <p className={`text-[11px] ${isActive ? "text-white/70" : "text-ink-400"}`}>
                {isActive ? "Serving now" : mins < 1 ? "Just now" : `Waiting ${mins} min`}
              </p>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts[0]?.[0] ?? "?").toUpperCase() + (parts[1]?.[0] ?? "").toUpperCase();
}

/** An older saved sale with only its summary: rebuild a receipt from what we have. */
function receiptFromSummary(r: RecentSale): ReceiptData {
  return {
    receiptNo: r.receiptNo,
    soldAt: r.soldAt,
    cashierName: r.cashierName,
    items: r.items.map((i) => ({
      name: i.name,
      unit: i.unit,
      quantity: i.quantity,
      unitPriceKobo: i.quantity ? Math.round(i.lineTotalKobo / i.quantity) : i.lineTotalKobo,
      lineTotalKobo: i.lineTotalKobo,
    })),
    subtotalKobo: r.totalKobo,
    discountKobo: 0,
    taxKobo: 0,
    totalKobo: r.totalKobo,
    paidKobo: r.paidKobo,
    balanceKobo: r.balanceKobo,
    tenderedKobo: r.paidKobo,
    changeKobo: 0,
    paymentMethod: r.paymentMethod as ReceiptData["paymentMethod"],
    offline: r.offline,
  };
}

const PAY_SHORT: Record<string, string> = {
  CASH: "Cash",
  TRANSFER: "Transfer",
  POS: "POS",
  CREDIT: "Credit",
  SPLIT: "Split",
};

/**
 * My sales: every sale made on this till, read from this computer's own copy,
 * so it opens the same with or without internet. A cashier sees their own
 * sales; an admin or manager sees everyone's on this till. Tap one to see the
 * receipt.
 */
function MySalesPanel({
  cashier,
  seeEveryone,
  timezone,
  load,
  onOpen,
  onClose,
}: {
  cashier: { id: string; name: string };
  seeEveryone: boolean;
  timezone: string;
  load: () => Promise<RecentSale[]>;
  onOpen: (sale: RecentSale) => void;
  onClose: () => void;
}) {
  const [all, setAll] = useState<RecentSale[] | null>(null);
  const [everyone, setEveryone] = useState(false);
  const [showReturned, setShowReturned] = useState(false);
  const [day, setDay] = useState<string | null>(null);
  const [q, setQ] = useState("");

  useEffect(() => {
    let alive = true;
    void load().then((rows) => alive && setAll(rows));
    return () => {
      alive = false;
    };
  }, [load]);

  const dayKey = useMemo(
    () => new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }),
    [timezone],
  );
  const dayLabel = useMemo(
    () => new Intl.DateTimeFormat("en-NG", { timeZone: timezone, weekday: "short", day: "numeric", month: "short" }),
    [timezone],
  );
  const timeFmt = useMemo(
    () => new Intl.DateTimeFormat("en-NG", { timeZone: timezone, hour: "numeric", minute: "2-digit" }),
    [timezone],
  );
  const [today] = useState(() => dayKey.format(new Date()));
  const [yesterday] = useState(() => dayKey.format(new Date(Date.now() - 86_400_000)));

  const mine = useMemo(
    () =>
      (all ?? []).filter(
        (r) =>
          (everyone && seeEveryone) ||
          r.cashierId === cashier.id ||
          (!r.cashierId && r.cashierName === cashier.name),
      ),
    [all, everyone, seeEveryone, cashier.id, cashier.name],
  );
  const days = useMemo(() => {
    const keys: string[] = [];
    for (const r of mine) {
      const k = dayKey.format(new Date(r.soldAt));
      if (!keys.includes(k)) keys.push(k);
    }
    if (!keys.includes(today)) keys.unshift(today);
    return keys.slice(0, 8);
  }, [mine, dayKey, today]);
  const shownDay = day ?? today;

  const onDay = useMemo(
    () => mine.filter((r) => dayKey.format(new Date(r.soldAt)) === shownDay),
    [mine, dayKey, shownDay],
  );
  // A returned receipt is no longer a sale: it leaves the list and the totals.
  const returnedCount = onDay.filter((r) => r.returnedAt).length;
  const listReturned = showReturned && seeEveryone;
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return onDay.filter((r) => {
      if (Boolean(r.returnedAt) !== listReturned) return false;
      if (!needle) return true;
      return (
        (r.receiptNo ?? "").toLowerCase().includes(needle) ||
        r.items.some((i) => i.name.toLowerCase().includes(needle))
      );
    });
  }, [onDay, q, listReturned]);

  const total = rows.reduce((n, r) => n + r.totalKobo, 0);
  const byMethod = new Map<string, number>();
  for (const r of rows) byMethod.set(r.paymentMethod, (byMethod.get(r.paymentMethod) ?? 0) + r.totalKobo);
  const waiting = rows.filter((r) => r.offline).length;

  const labelFor = (k: string) =>
    k === today ? "Today" : k === yesterday ? "Yesterday" : dayLabel.format(new Date(`${k}T12:00:00`));

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-ink-950/50 backdrop-blur-[2px]" onClick={onClose}>
      <aside
        className="flex h-full w-full max-w-lg flex-col bg-surface text-ink-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        aria-label="My sales"
      >
        <div className="texture-waves shrink-0 bg-navy-900 px-5 pb-4 pt-4 text-white">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-brand-300">
                {everyone && seeEveryone ? "Everyone on this till" : cashier.name}
              </p>
              <h2 className="text-xl font-extrabold">My sales</h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-full p-1.5 text-white/80 transition hover:bg-white/15 hover:text-white"
              aria-label="Close my sales"
            >
              <X className="h-5 w-5" aria-hidden />
            </button>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <div className="rounded-2xl bg-white/10 px-3 py-2 ring-1 ring-white/10">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-white/65">{labelFor(shownDay)}</p>
              <p className="tabular text-2xl font-extrabold">{formatNaira(total)}</p>
            </div>
            <div className="rounded-2xl bg-white/10 px-3 py-2 ring-1 ring-white/10">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-white/65">
                {listReturned ? "Returned" : "Sales"}
              </p>
              <p className="tabular text-2xl font-extrabold">{rows.length}</p>
            </div>
          </div>
          {byMethod.size > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {[...byMethod].map(([m, k]) => (
                <span key={m} className="rounded-full bg-white/10 px-2.5 py-1 text-xs font-semibold text-white/90">
                  {PAY_SHORT[m] ?? m} {formatNaira(k)}
                </span>
              ))}
            </div>
          ) : null}
        </div>

        <div className="shrink-0 space-y-2.5 border-b border-hairline px-4 py-3">
          <div className="flex gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {days.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setDay(k)}
                className={`btn btn-sm shrink-0 ${k === shownDay ? "btn-navy" : "btn-outline"}`}
              >
                {labelFor(k)}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <label className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" aria-hidden />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Receipt number or product"
                className="input h-10 pl-9"
                autoFocus
              />
            </label>
            {seeEveryone && (returnedCount > 0 || listReturned) ? (
              <button
                type="button"
                onClick={() => setShowReturned((v) => !v)}
                aria-pressed={listReturned}
                className={`btn btn-sm h-10 shrink-0 ${listReturned ? "bg-bad-700 text-white" : "btn-outline text-bad-700"}`}
                title="Receipts returned on this day"
              >
                <RotateCcw className="h-4 w-4" aria-hidden />
                Returned {returnedCount}
              </button>
            ) : null}
            {seeEveryone ? (
              <button
                type="button"
                onClick={() => setEveryone((v) => !v)}
                aria-pressed={everyone}
                className={`btn btn-sm h-10 shrink-0 ${everyone ? "btn-navy" : "btn-outline"}`}
              >
                <Users className="h-4 w-4" aria-hidden />
                Everyone
              </button>
            ) : null}
          </div>
          <p className="flex items-center gap-1.5 text-xs text-ink-500">
            <WifiOff className="h-3.5 w-3.5" aria-hidden />
            Saved on this till, so it works without internet.
            {waiting > 0 ? ` ${waiting} not sent yet.` : ""}
          </p>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {all === null ? (
            <p className="p-6 text-center text-sm text-ink-500">Loading…</p>
          ) : rows.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
              <ReceiptText className="h-8 w-8 text-ink-300" aria-hidden />
              <p className="font-semibold text-ink-900">No sales {q ? "match that" : labelFor(shownDay).toLowerCase() === "today" ? "yet today" : "on this day"}</p>
              <p className="max-w-xs text-sm text-ink-500">Sales you make on this till show here, with their receipts.</p>
            </div>
          ) : (
            <ul className="divide-y divide-hairline">
              {rows.map((r) => {
                const count = r.items.reduce((n, i) => n + i.quantity, 0);
                const printed = Boolean(r.printedAt);
                return (
                  <li key={r.localId}>
                    <button
                      type="button"
                      onClick={() => onOpen(r)}
                      className="flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-canvas"
                    >
                      <span className="w-14 shrink-0 text-sm font-bold tabular-nums text-ink-900">
                        {timeFmt.format(new Date(r.soldAt))}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-semibold text-ink-950">
                            {r.receiptNo ?? "Not sent yet"}
                          </span>
                          {r.offline ? (
                            <span className="shrink-0 rounded bg-brand-50 px-1.5 py-0.5 text-[10px] font-bold uppercase text-brand-700">
                              Offline
                            </span>
                          ) : null}
                          {r.returnedAt ? (
                            <span className="shrink-0 rounded bg-bad-50 px-1.5 py-0.5 text-[10px] font-bold uppercase text-bad-700">
                              Returned
                            </span>
                          ) : (r.partReturnedKobo ?? 0) > 0 ? (
                            <span
                              className="shrink-0 rounded bg-brand-50 px-1.5 py-0.5 text-[10px] font-bold uppercase text-brand-700"
                              title={`${formatNaira(r.partReturnedKobo ?? 0)} of items handed back`}
                            >
                              Items returned
                            </span>
                          ) : printed ? (
                            <span className="shrink-0 rounded bg-ink-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-ink-600">
                              Printed
                            </span>
                          ) : null}
                        </span>
                        <span className="block truncate text-xs text-ink-500">
                          {fmtQty(count)} item{count === 1 ? "" : "s"} · {r.items.map((i) => i.name).join(", ")}
                          {everyone && seeEveryone ? ` · ${r.cashierName}` : ""}
                        </span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span
                          className={`tabular block text-base font-extrabold ${r.returnedAt ? "text-ink-400 line-through" : "text-ink-950"}`}
                        >
                          {formatNaira(r.totalKobo)}
                        </span>
                        <span className="block text-xs text-ink-500">{PAY_SHORT[r.paymentMethod] ?? r.paymentMethod}</span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-ink-300" aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}


// ─────────────────────────────────────────────────────────────────────────────
// Who is on the till: the gate in front of it
// ─────────────────────────────────────────────────────────────────────────────

const noSubscribe = () => () => {};

type Gate =
  | { kind: "wait" }
  | { kind: "locked"; note?: string | null }
  | { kind: "open"; boot: PosBootstrap };

/**
 * Decides who is using the till before it opens, and shows the lock screen
 * after a sign-out. Cashiers can sign out and the next one sign in with no
 * internet (see lib/offlineTill.ts). Each person gets a fresh till (keyed by
 * their id), so one cashier's open customers never land on another's.
 *
 * The server page is built for whoever's session loaded it. When a different
 * person signed in here offline, their own name, counter and till permissions
 * are used instead, and once the internet is back their session is renewed
 * from their offline pass and the page reloads as them.
 */
export default function Till({
  bootstrap,
  initialTheme = "light",
}: {
  bootstrap: PosBootstrap;
  initialTheme?: "light" | "dark";
}) {
  const orgId = bootstrap.org.id;
  // True only in the browser (localStorage lives there), false while the server renders.
  const inBrowser = useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );
  /** Set by signing out or in on this screen; until then the stored choice decides. */
  const [chosen, setChosen] = useState<Gate | null>(null);

  const bootFor = useCallback(
    (p: StoredPerson): PosBootstrap =>
      p.id === bootstrap.cashier.id
        ? { ...bootstrap, offline: bootstrap.offline ?? p }
        : {
            ...bootstrap,
            cashier: { id: p.id, name: p.name, department: p.department },
            permissions: p.permissions,
            offline: p,
          },
    [bootstrap],
  );

  // What this computer last said: who is on the till, or that it is locked.
  const stored = useMemo<Gate>(() => {
    if (!inBrowser) return { kind: "wait" };
    const active = readActive(orgId);
    if (!active || ("userId" in active && active.userId === bootstrap.cashier.id)) {
      return { kind: "open", boot: bootstrap };
    }
    if ("locked" in active) return { kind: "locked" };
    const person = getPerson(active.userId);
    if (person && (!person.branchId || person.branchId === bootstrap.branch.id)) {
      return { kind: "open", boot: bootFor(person) };
    }
    return { kind: "locked" };
  }, [inBrowser, orgId, bootstrap, bootFor]);

  const gate = chosen ?? stored;

  // Keep the stored choice in step with what is shown.
  useEffect(() => {
    if (!inBrowser) return;
    refreshPerson(bootstrap.offline);
    if (gate.kind === "open") setActive(orgId, gate.boot.cashier.id);
    else if (gate.kind === "locked") lockTill(orgId);
  }, [inBrowser, gate, orgId, bootstrap.offline]);

  // Someone signed in here offline: once online, renew their own session from
  // their pass, then reload so everything on the till runs as them.
  const renewing = useRef(false);
  const renew = useCallback(async () => {
    if (gate.kind !== "open" || renewing.current) return;
    const pass = gate.boot.offline?.pass;
    if (!pass || (typeof navigator !== "undefined" && !navigator.onLine)) return;
    renewing.current = true;
    try {
      const res = await fetchWithTimeout(
        "/api/auth/offline-resume",
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pass }) },
        8000,
      );
      if (res.ok) {
        window.location.reload();
        return;
      }
      if (res.status === 401) {
        // Pass no longer good (password changed, deactivated, expired): sign in properly.
        forgetPerson(gate.boot.cashier.id);
        clearActive();
        window.location.href = "/signin?next=/pos";
        return;
      }
    } catch {
      /* still offline */
    }
    renewing.current = false;
  }, [gate]);

  useEffect(() => {
    if (gate.kind !== "open" || gate.boot.cashier.id === bootstrap.cashier.id) return;
    void renew();
    const onOnline = () => void renew();
    window.addEventListener("online", onOnline);
    const timer = window.setInterval(() => void renew(), 60_000);
    return () => {
      window.removeEventListener("online", onOnline);
      window.clearInterval(timer);
    };
  }, [gate, bootstrap.cashier.id, renew]);

  const signOut = useCallback(async () => {
    lockTill(orgId);
    const online = typeof navigator === "undefined" || navigator.onLine;
    if (online && !netRecentlyFailed()) {
      try {
        const res = await fetchWithTimeout("/api/auth/signout", { method: "POST" }, 4000);
        if (res.ok) {
          window.location.href = "/signin?next=/pos";
          return;
        }
      } catch {
        /* offline after all: lock here */
      }
    }
    setChosen({ kind: "locked" });
  }, [orgId]);

  const unlock = useCallback(
    (p: StoredPerson) => {
      setActive(orgId, p.id);
      setChosen({ kind: "open", boot: bootFor(p) });
    },
    [orgId, bootFor],
  );

  if (gate.kind === "wait") {
    return <div className="min-h-dvh bg-navy-950" aria-busy="true" />;
  }
  if (gate.kind === "locked") {
    const people = listPeople(orgId, bootstrap.branch.id).map((p) => ({
      id: p.id,
      name: p.name,
      login: p.logins.find((l) => !l.includes("@")) ?? p.logins[0] ?? "",
    }));
    return (
      <LockScreen
        orgId={orgId}
        orgName={bootstrap.org.name}
        branchId={bootstrap.branch.id}
        branchName={bootstrap.branch.name}
        people={people}
        note={gate.note}
        onUnlock={unlock}
      />
    );
  }
  return (
    <TillInner
      key={gate.boot.cashier.id}
      bootstrap={gate.boot}
      initialTheme={initialTheme}
      onSignOut={() => void signOut()}
      onSignInNeeded={() => void renew()}
    />
  );
}


/** A labelled group in the till's header menu. */
function MenuGroup({ label, last, children }: { label: string; last?: boolean; children: React.ReactNode }) {
  return (
    <div className={last ? "" : "border-b border-hairline pb-1.5 mb-1.5"}>
      <p className="px-4 pb-1 pt-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-ink-400">{label}</p>
      {children}
    </div>
  );
}

/** One action in the till's header menu. */
function MenuItem({
  icon,
  label,
  hint,
  disabled,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  hint?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      disabled={disabled}
      className="flex w-full items-start gap-3 px-4 py-2 text-left transition hover:bg-navy-50 disabled:opacity-60"
    >
      <span className="mt-0.5 text-navy-700">{icon}</span>
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-ink-900">{label}</span>
        {hint ? <span className="block text-xs text-ink-500">{hint}</span> : null}
      </span>
    </button>
  );
}
