import "server-only";

import { stockBreakdownText } from "@/lib/stockUnits";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { prisma } from "./db";

/**
 * Stock records for printing or sending: Excel, PDF and Word.
 *
 * One data builder, three renderers, so every format shows the same figures.
 * Quantities come from StockLevel (one branch, or all branches added up).
 * Values are at cost and at the retail price, in kobo until the renderer.
 *
 * Value at cost  = quantity on hand × cost price: what the stock cost you.
 * Value at price = quantity on hand × selling price: what it brings in if
 *                  every piece sells at the shelf price.
 * Gain           = value at price − value at cost: the profit waiting in the
 *                  stock. Products with no cost price are left out of the
 *                  gain, because their whole price would wrongly count as gain.
 */

export type ExportDepartment = "ALL" | "SUPERMARKET" | "PHARMACY";
export type ExportFormat = "xlsx" | "pdf" | "docx";

export interface StockExportRow {
  name: string;
  sku: string;
  barcode: string | null;
  category: string | null;
  unit: string;
  quantity: number;
  /** On hand in bigger units: "1 roll, 9 pcs". Null when the product has none. */
  bigUnits: string | null;
  minStock: number;
  costKobo: number;
  priceKobo: number;
  costValueKobo: number;
  retailValueKobo: number;
  /** Selling price − cost price, for one. Null when no cost price is set. */
  gainEachKobo: number | null;
  /** Gain on everything on hand. Null when no cost price is set. */
  gainKobo: number | null;
  expiryDate: Date | null;
  status: "OK" | "LOW" | "OUT";
}

export type Totals = {
  items: number;
  units: number;
  costValueKobo: number;
  retailValueKobo: number;
  /** Gain on the products that have a cost price. */
  gainKobo: number;
  /** Gain as a share of what that stock cost: ₦20 gain on ₦100 = 20%. */
  gainPct: number | null;
  /** Products with no cost price, left out of the gain. */
  noCost: number;
  low: number;
  out: number;
};

/** One category inside a counter: "Provisions", "Pain relief", or "No category". */
export interface StockExportGroup {
  category: string;
  rows: StockExportRow[];
  totals: Totals;
}

/** One counter (or the whole shop when the shop doesn't split counters). */
export interface StockExportSection {
  title: string; // "Pharmacy", "Supermarket", or "All products"
  groups: StockExportGroup[];
  totals: Totals;
}

export interface StockExport {
  shopName: string;
  branchName: string; // "Ikeja Main" or "All branches"
  departmentLabel: string;
  /** Set when one category was asked for. */
  categoryLabel: string | null;
  generatedAt: Date;
  generatedBy: string;
  timezone: string;
  sections: StockExportSection[];
  grand: Totals;
}

const LABELS: Record<string, string> = { SUPERMARKET: "Supermarket", PHARMACY: "Pharmacy" };
const NO_CATEGORY = "No category";

export async function buildStockExport(opts: {
  organizationId: string;
  shopName: string;
  timezone: string;
  branch: { id: string; name: string } | null; // null = all branches
  department: ExportDepartment;
  departmentsEnabled: boolean;
  /** A category id, "none" for products with no category, or null for all. */
  categoryId: string | null;
  generatedBy: string;
  defaultLowStock: number;
}): Promise<StockExport> {
  const [products, category] = await Promise.all([
    prisma.product.findMany({
      where: {
        organizationId: opts.organizationId,
        isActive: true,
        ...(opts.department !== "ALL" ? { department: opts.department } : {}),
        ...(opts.categoryId === "none" ? { categoryId: null } : opts.categoryId ? { categoryId: opts.categoryId } : {}),
      },
      orderBy: { name: "asc" },
      select: {
        name: true,
        sku: true,
        barcode: true,
        unit: true,
        department: true,
        minStock: true,
        costPriceKobo: true,
        sellingPriceKobo: true,
        expiryDate: true,
        packQty: true,
        rollQty: true,
        cartonQty: true,
        extraUnits: true,
        category: { select: { name: true, sortOrder: true } },
        stockLevels: {
          where: opts.branch ? { branchId: opts.branch.id } : {},
          select: { quantity: true },
        },
      },
    }),
    opts.categoryId && opts.categoryId !== "none"
      ? prisma.category.findFirst({ where: { id: opts.categoryId, organizationId: opts.organizationId }, select: { name: true } })
      : Promise.resolve(null),
  ]);

  const all = products.map((p) => {
    const quantity = p.stockLevels.reduce((t, l) => t + l.quantity, 0);
    const floor = p.minStock > 0 ? p.minStock : opts.defaultLowStock;
    const row: StockExportRow & { department: string; sortOrder: number } = {
      department: p.department,
      sortOrder: p.category?.sortOrder ?? 0,
      name: p.name,
      sku: p.sku,
      barcode: p.barcode,
      category: p.category?.name ?? null,
      unit: p.unit,
      quantity,
      bigUnits: stockBreakdownText(Math.round(quantity * 1000) / 1000, p, p.unit),
      minStock: p.minStock,
      costKobo: p.costPriceKobo,
      priceKobo: p.sellingPriceKobo,
      costValueKobo: Math.round(Math.max(0, quantity) * p.costPriceKobo),
      retailValueKobo: Math.round(Math.max(0, quantity) * p.sellingPriceKobo),
      gainEachKobo: p.costPriceKobo > 0 ? p.sellingPriceKobo - p.costPriceKobo : null,
      // "+ 0" turns -0 (nothing on hand, priced below cost) into a plain 0.
      gainKobo: p.costPriceKobo > 0 ? Math.round(Math.max(0, quantity) * (p.sellingPriceKobo - p.costPriceKobo)) + 0 : null,
      expiryDate: p.expiryDate,
      status: quantity <= 0 ? "OUT" : quantity <= floor ? "LOW" : "OK",
    };
    return row;
  });

  const split = opts.departmentsEnabled && opts.department === "ALL";
  const counters: [string, typeof all][] = split
    ? (["SUPERMARKET", "PHARMACY"] as const)
        .map((d) => [LABELS[d], all.filter((r) => r.department === d)] as [string, typeof all])
        .filter(([, rows]) => rows.length > 0)
    : [[opts.department === "ALL" ? "All products" : LABELS[opts.department], all]];

  const sections: StockExportSection[] = counters.map(([title, rows]) => {
    // Group by category, in the shop's own category order, "No category" last.
    const byCat = new Map<string, typeof rows>();
    for (const r of rows) {
      const key = r.category ?? NO_CATEGORY;
      if (!byCat.has(key)) byCat.set(key, []);
      byCat.get(key)!.push(r);
    }
    const groups = [...byCat.entries()]
      .sort(([a, ra], [b, rb]) => {
        if (a === NO_CATEGORY) return 1;
        if (b === NO_CATEGORY) return -1;
        return ra[0].sortOrder - rb[0].sortOrder || a.localeCompare(b);
      })
      .map(([category, list]) => ({ category, rows: list, totals: totalsOf(list) }));
    return { title, groups, totals: totalsOf(rows) };
  });

  return {
    shopName: opts.shopName,
    branchName: opts.branch?.name ?? "All branches",
    departmentLabel:
      opts.department === "ALL" ? (opts.departmentsEnabled ? "Supermarket and pharmacy" : "All products") : LABELS[opts.department],
    categoryLabel: opts.categoryId === "none" ? NO_CATEGORY : (category?.name ?? null),
    generatedAt: new Date(),
    generatedBy: opts.generatedBy,
    timezone: opts.timezone,
    sections,
    grand: totalsOf(all),
  };
}

function totalsOf(rows: StockExportRow[]): Totals {
  const costed = rows.filter((r) => r.gainKobo !== null);
  const gainKobo = costed.reduce((t, r) => t + (r.gainKobo ?? 0), 0);
  const costedCost = costed.reduce((t, r) => t + r.costValueKobo, 0);
  return {
    items: rows.length,
    units: rows.reduce((t, r) => t + Math.max(0, r.quantity), 0),
    costValueKobo: rows.reduce((t, r) => t + r.costValueKobo, 0),
    retailValueKobo: rows.reduce((t, r) => t + r.retailValueKobo, 0),
    gainKobo,
    gainPct: costedCost > 0 ? (gainKobo / costedCost) * 100 : null,
    noCost: rows.length - costed.length,
    low: rows.filter((r) => r.status === "LOW").length,
    out: rows.filter((r) => r.status === "OUT").length,
  };
}

/** "Pharmacy, Pain relief" style subtitle used by every format. */
function scopeLine(data: StockExport) {
  return `Stock record: ${data.departmentLabel}${data.categoryLabel ? `, ${data.categoryLabel}` : ""}, ${data.branchName}`;
}
const summaryLine = (t: Totals) =>
  `${t.items} products, ${qty(t.units)} units, worth ${naira(t.costValueKobo)} at cost and ${naira(t.retailValueKobo)} at selling price. ` +
  `Gain ${naira(t.gainKobo)}${t.gainPct !== null ? ` (${pct(t.gainPct)})` : ""}. ${t.low} low, ${t.out} out of stock.`;

/** "25.0%" */
const pct = (n: number) => `${n.toLocaleString("en-NG", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;

/** What the money columns mean, printed at the end of every file. */
const KEY: [string, string][] = [
  ["Value at cost", "On hand × cost price. What the stock on the shelf cost you to buy."],
  ["Value at price", "On hand × selling price. What it brings in if every piece sells at its shelf price."],
  ["Gain each", "Selling price − cost price, for one piece. What you make on each one sold."],
  ["Total gain", "Value at price − value at cost. The profit waiting in the stock you have now."],
  ["Gain %", "Total gain ÷ value at cost. ₦20 gain on stock that cost ₦100 is 20%."],
  ["Bigger units", "On hand counted in rolls, packs, cartons or your own units, then loose pieces. 19 pieces with a roll of 10 shows as 1 roll, 9 pcs."],
  ["No cost price", "Products with no cost price are left out of the gain, so it isn't shown bigger than it is. Add their cost price to include them."],
];

/** One plain sentence for a totals block. */
export function gainSentence(label: string, t: Totals): string {
  const parts = [
    `${label}: stock worth ${naira(t.costValueKobo)} at cost and ${naira(t.retailValueKobo)} at selling price`,
    `a gain of ${naira(t.gainKobo)}${t.gainPct !== null ? ` (${pct(t.gainPct)} on cost)` : ""}`,
  ];
  let s = parts.join(", ") + ".";
  if (t.noCost > 0) s += ` ${t.noCost} ${t.noCost === 1 ? "product has" : "products have"} no cost price and ${t.noCost === 1 ? "is" : "are"} left out of the gain.`;
  return s;
}

// ── shared formatting ───────────────────────────────────────────────────────

const naira = (kobo: number) =>
  "₦" + (kobo / 100).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qty = (n: number) => n.toLocaleString("en-NG", { maximumFractionDigits: 3 });
const STATUS_LABEL = { OK: "In stock", LOW: "Low", OUT: "Out of stock" } as const;

function stamp(d: Date, tz: string) {
  return new Intl.DateTimeFormat("en-NG", { timeZone: tz, dateStyle: "medium", timeStyle: "short" }).format(d);
}
function day(d: Date | null) {
  if (!d) return "";
  return new Intl.DateTimeFormat("en-NG", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" }).format(d);
}

export function exportFileName(data: StockExport, format: ExportFormat) {
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: data.timezone }).format(data.generatedAt);
  const scope = [data.departmentLabel, data.categoryLabel].filter(Boolean).map((x) => slug(x!)).join("-");
  return `stock-${slug(data.shopName)}-${scope}-${date}.${format}`;
}

// ── Excel ───────────────────────────────────────────────────────────────────

export async function renderXlsx(data: StockExport): Promise<Buffer> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "Coderswurld Inventory";
  wb.created = data.generatedAt;
  const money = '"₦"#,##0.00';
  const NAVY = "FF1D3A8A";
  const solid = (argb: string) => ({ type: "pattern" as const, pattern: "solid" as const, fgColor: { argb } });

  // Sheet 1: every product, grouped by counter then category. This is the
  // sheet Excel opens on, so the products are the first thing anyone sees.
  const ws = wb.addWorksheet("Stock record", {
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
    headerFooter: { oddFooter: "&LCoderswurld Inventory&RPage &P of &N" },
  });
  ws.columns = [
    { width: 5 }, { width: 34 }, { width: 14 }, { width: 16 }, { width: 8 }, { width: 10 },
    { width: 10 }, { width: 13 }, { width: 13 }, { width: 15 }, { width: 15 },
    { width: 12 }, { width: 15 }, { width: 9 }, { width: 13 }, { width: 13 }, { width: 26 },
  ];
  const HEAD = [
    "#", "Product", "SKU", "Barcode", "Unit", "On hand", "Reorder at", "Cost price", "Selling price",
    "Value at cost", "Value at price", "Gain each", "Total gain", "Gain %", "Nearest expiry", "Status", "On hand in bigger units",
  ];
  const LAST = HEAD.length;
  const GREEN = "FF15803D";
  const RED = "FFB91C1C";
  ws.addRow([data.shopName]).font = { bold: true, size: 16 };
  ws.addRow([scopeLine(data)]).font = { size: 12 };
  ws.addRow([`Printed ${stamp(data.generatedAt, data.timezone)} by ${data.generatedBy}`]).font = { color: { argb: "FF6A6A6A" } };
  ws.addRow([]);

  // At a glance: the four figures most people open the file for.
  const glance = (label: string, value: number | string, fmt?: string, color?: string) => {
    const r = ws.addRow(["", label, value]);
    r.getCell(2).font = { bold: true, color: { argb: "FF3A3A3A" } };
    r.getCell(3).font = { bold: true, size: 12, color: color ? { argb: color } : undefined };
    if (fmt) r.getCell(3).numFmt = fmt;
    ws.mergeCells(r.number, 3, r.number, 4);
  };
  const g0 = data.grand;
  ws.addRow(["", "AT A GLANCE"]).getCell(2).font = { bold: true, size: 11, color: { argb: NAVY } };
  glance("Value at cost", g0.costValueKobo / 100, money);
  glance("Value at selling price", g0.retailValueKobo / 100, money);
  glance("Total gain", g0.gainKobo / 100, money, g0.gainKobo < 0 ? RED : GREEN);
  glance("Gain %", g0.gainPct !== null ? g0.gainPct / 100 : "", "0.0%", g0.gainKobo < 0 ? RED : GREEN);
  if (g0.noCost > 0) {
    ws.addRow(["", `${g0.noCost} ${g0.noCost === 1 ? "product has" : "products have"} no cost price and ${g0.noCost === 1 ? "is" : "are"} left out of the gain.`])
      .getCell(2).font = { italic: true, color: { argb: "FFB45309" } };
  }
  ws.addRow([]);
  const head = ws.addRow(HEAD);
  head.eachCell((c) => {
    c.font = { bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = solid(NAVY);
    c.alignment = { vertical: "middle", wrapText: true };
  });
  head.height = 22;

  const band = (text: string, fill: string, color: string, size: number) => {
    const r = ws.addRow([text]);
    ws.mergeCells(r.number, 1, r.number, LAST);
    r.getCell(1).font = { bold: true, size, color: { argb: color } };
    r.getCell(1).fill = solid(fill);
    r.height = size + 9;
  };
  const totalRow = (label: string, t: Totals, strong: boolean) => {
    const r = ws.addRow([
      "", label, "", "", "", t.units, "", "", "", t.costValueKobo / 100, t.retailValueKobo / 100,
      "", t.gainKobo / 100, t.gainPct !== null ? t.gainPct / 100 : "", "", `${t.low} low, ${t.out} out`,
    ]);
    r.font = { bold: true, size: strong ? 11 : 10 };
    [10, 11, 13].forEach((c) => (r.getCell(c).numFmt = money));
    r.getCell(14).numFmt = "0.0%";
    [13, 14].forEach((c) => (r.getCell(c).font = { bold: true, color: { argb: t.gainKobo < 0 ? RED : GREEN } }));
    r.eachCell((c) => (c.border = { top: { style: strong ? "medium" : "thin", color: { argb: NAVY } } }));
    // The estimate in words, under each total.
    const w = ws.addRow(["", gainSentence(label.replace(/ total$/, ""), t)]);
    ws.mergeCells(w.number, 2, w.number, LAST);
    w.getCell(2).font = { italic: true, size: 9.5, color: { argb: "FF4A4A4A" } };
    w.getCell(2).alignment = { wrapText: true };
    w.height = 26;
  };

  // Number formats once per column, not once per cell: much faster on big files.
  [8, 9, 10, 11, 12, 13].forEach((c) => (ws.getColumn(c).numFmt = money));
  ws.getColumn(14).numFmt = "0.0%";
  ws.getColumn(15).numFmt = "dd mmm yyyy";
  const rowCount = data.sections.reduce((t, sec) => t + sec.groups.reduce((u, g) => u + g.rows.length, 0), 0);
  const zebra = rowCount <= 20_000;

  for (const sec of data.sections) {
    if (data.sections.length > 1 || sec.title !== "All products") band(sec.title.toUpperCase(), NAVY, "FFFFFFFF", 12);
    let n = 0;
    for (const g of sec.groups) {
      band(g.category, "FFE8EDF8", NAVY, 11);
      g.rows.forEach((r, i) => {
        n++;
        const row = ws.addRow([
          n, r.name, r.sku, r.barcode ?? "", r.unit, r.quantity, r.minStock,
          r.costKobo / 100, r.priceKobo / 100, r.costValueKobo / 100, r.retailValueKobo / 100,
          r.gainEachKobo !== null ? r.gainEachKobo / 100 : "No cost price",
          r.gainKobo !== null ? r.gainKobo / 100 : "",
          r.gainEachKobo !== null && r.costKobo > 0 ? r.gainEachKobo / r.costKobo : "",
          r.expiryDate ?? "", STATUS_LABEL[r.status], r.bigUnits ?? "",
        ]);
        if (r.status !== "OK") row.getCell(16).font = { bold: true, color: { argb: r.status === "OUT" ? "FFB91C1C" : "FFB45309" } };
        if (r.gainEachKobo === null) row.getCell(12).font = { italic: true, color: { argb: "FFB45309" } };
        else if (r.gainEachKobo < 0) [12, 13, 14].forEach((c) => (row.getCell(c).font = { bold: true, color: { argb: RED } }));
        // Striped rows help reading, but styling every cell of a 200,000-row
        // file takes most of a minute; big files go plain.
        if (zebra && i % 2 === 1) row.eachCell((c) => (c.fill = solid("FFF7F8FC")));
      });
      totalRow(`${g.category} total`, g.totals, false);
    }
    totalRow(`${sec.title} total`, sec.totals, true);
    ws.addRow([]);
  }
  if (data.sections.length > 1) totalRow("Grand total", data.grand, true);
  ws.views = [{ state: "frozen", ySplit: head.number }];
  ws.pageSetup.printTitlesRow = `${head.number}:${head.number}`;

  // Sheet 2: one line per counter and category, for a quick look.
  const s = wb.addWorksheet("Summary by category");
  s.columns = [
    { width: 18 }, { width: 28 }, { width: 11 }, { width: 11 }, { width: 18 }, { width: 20 },
    { width: 18 }, { width: 9 }, { width: 14 }, { width: 8 }, { width: 13 },
  ];
  s.addRow([data.shopName]).font = { bold: true, size: 16 };
  s.addRow([`Summary by category, ${data.branchName}`]);
  s.addRow([]);
  const sh = s.addRow([
    "Counter", "Category", "Products", "Units", "Value at cost", "Value at selling price",
    "Total gain", "Gain %", "No cost price", "Low", "Out of stock",
  ]);
  sh.eachCell((c) => {
    c.font = { bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = solid(NAVY);
  });
  const line = (a: string, b: string, t: Totals, bold = false) => {
    const r = s.addRow([
      a, b, t.items, t.units, t.costValueKobo / 100, t.retailValueKobo / 100,
      t.gainKobo / 100, t.gainPct !== null ? t.gainPct / 100 : "", t.noCost || "", t.low, t.out,
    ]);
    [5, 6, 7].forEach((c) => (r.getCell(c).numFmt = money));
    r.getCell(8).numFmt = "0.0%";
    if (bold) r.font = { bold: true };
    [7, 8].forEach((c) => (r.getCell(c).font = { bold, color: { argb: t.gainKobo < 0 ? RED : GREEN } }));
  };
  for (const sec of data.sections) {
    for (const g of sec.groups) line(sec.title, g.category, g.totals);
    line(sec.title, "All categories", sec.totals, true);
  }
  if (data.sections.length > 1) line("Whole shop", "", data.grand, true);

  // Sheet 3: what the money columns mean.
  const k = wb.addWorksheet("What the columns mean");
  k.columns = [{ width: 20 }, { width: 100 }];
  k.addRow(["What the money columns mean"]).font = { bold: true, size: 14 };
  k.addRow([]);
  for (const [term, meaning] of KEY) {
    const r = k.addRow([term, meaning]);
    r.getCell(1).font = { bold: true };
    r.getCell(2).alignment = { wrapText: true };
  }

  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ── PDF ─────────────────────────────────────────────────────────────────────

async function fonts() {
  const dir = path.join(process.cwd(), "assets", "fonts");
  const [regular, bold] = await Promise.all([
    readFile(path.join(dir, "DejaVuSansCondensed.ttf")),
    readFile(path.join(dir, "DejaVuSansCondensed-Bold.ttf")),
  ]);
  return { regular, bold };
}

export async function renderPdf(data: StockExport): Promise<Buffer> {
  const PDFDocument = (await import("pdfkit")).default;
  const { regular, bold } = await fonts();
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 32, bufferPages: true, info: { Title: `${data.shopName} stock record`, Author: "Coderswurld Inventory" } });
  doc.registerFont("R", regular);
  doc.registerFont("B", bold);
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));

  const NAVY = "#1d3a8a";
  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom - 24;

  // Column plan (widths add up to the printable width).
  const cols = [
    { h: "#", w: 22, a: "right" },
    { h: "Product", w: 122, a: "left" },
    { h: "SKU", w: 58, a: "left" },
    { h: "Unit", w: 36, a: "left" },
    { h: "On hand", w: 42, a: "right" },
    { h: "Cost", w: 54, a: "right" },
    { h: "Price", w: 54, a: "right" },
    { h: "Value (cost)", w: 66, a: "right" },
    { h: "Value (price)", w: 66, a: "right" },
    { h: "Gain each", w: 52, a: "right" },
    { h: "Total gain", w: 66, a: "right" },
    { h: "Expiry", w: 58, a: "center" },
    { h: "Status", w: 0, a: "left" },
  ] as const;
  const GAIN_COLS = new Set([9, 10]);
  const used = cols.reduce((t, c) => t + c.w, 0);
  const widths = cols.map((c) => (c.w === 0 ? width - used : c.w));

  function header() {
    doc.font("B").fontSize(16).fillColor("#0a0a0a").text(data.shopName, left, 32);
    doc.font("R").fontSize(10).fillColor("#444").text(scopeLine(data));
    doc.fontSize(8.5).fillColor("#6a6a6a").text(`Printed ${stamp(data.generatedAt, data.timezone)} by ${data.generatedBy}`);
    doc.moveDown(0.6);
  }

  function tableHead() {
    const y = doc.y;
    doc.rect(left, y, width, 18).fill(NAVY);
    let x = left;
    doc.font("B").fontSize(7.5).fillColor("#fff");
    cols.forEach((c, i) => {
      doc.text(c.h, x + 3, y + 5, { width: widths[i] - 6, align: c.a, lineBreak: false });
      x += widths[i];
    });
    doc.y = y + 18;
  }

  function row(cells: string[], opts: { bold?: boolean; shade?: boolean; statusColor?: string; gainColor?: string } = {}) {
    doc.font(opts.bold ? "B" : "R").fontSize(7.5);
    const h = Math.max(14, doc.heightOfString(cells[1], { width: widths[1] - 6 }) + 6);
    if (doc.y + h > bottom()) {
      doc.addPage();
      doc.y = doc.page.margins.top;
      tableHead();
      doc.font(opts.bold ? "B" : "R").fontSize(7.5);
    }
    const y = doc.y;
    if (opts.shade) doc.rect(left, y, width, h).fill("#f4f6fb");
    let x = left;
    cells.forEach((text, i) => {
      doc.fillColor(
        i === cells.length - 1 && opts.statusColor ? opts.statusColor : GAIN_COLS.has(i) && opts.gainColor ? opts.gainColor : "#111",
      );
      doc.font(opts.bold || (i === cells.length - 1 && opts.statusColor) ? "B" : "R");
      doc.text(text, x + 3, y + 3, { width: widths[i] - 6, align: cols[i].a, lineBreak: i === 1 });
      x += widths[i];
    });
    doc.y = y + h;
  }

  function band(text: string) {
    if (doc.y + 34 > bottom()) {
      doc.addPage();
      doc.y = doc.page.margins.top;
      tableHead();
    }
    const y = doc.y;
    doc.rect(left, y, width, 16).fill("#e8edf8");
    doc.font("B").fontSize(8.5).fillColor(NAVY).text(text, left + 6, y + 4, { width: width - 12, lineBreak: false });
    doc.y = y + 16;
  }

  /** A small boxed note: the estimate in words under each total. */
  function note(text: string) {
    doc.font("R").fontSize(7.5);
    const h = doc.heightOfString(text, { width: width - 16 }) + 8;
    if (doc.y + h > bottom()) {
      doc.addPage();
      doc.y = doc.page.margins.top;
    }
    const y = doc.y;
    doc.fillColor("#4a4a4a").text(text, left + 8, y + 3, { width: width - 16 });
    doc.y = y + h;
  }

  const gainColor = (k: number | null) => (k === null ? "#b45309" : k < 0 ? "#b91c1c" : "#15803d");

  header();

  // At a glance
  {
    const g = data.grand;
    const boxes: [string, string, string?][] = [
      ["Value at cost", naira(g.costValueKobo)],
      ["Value at selling price", naira(g.retailValueKobo)],
      ["Total gain", naira(g.gainKobo), gainColor(g.gainKobo)],
      ["Gain %", g.gainPct !== null ? pct(g.gainPct) : "", gainColor(g.gainKobo)],
    ];
    const bw = (width - 3 * 8) / 4;
    const y = doc.y;
    boxes.forEach(([label, value, color], i) => {
      const x = left + i * (bw + 8);
      doc.roundedRect(x, y, bw, 40, 5).fill("#f1f4fb");
      doc.font("R").fontSize(7.5).fillColor("#555").text(label.toUpperCase(), x + 8, y + 7, { width: bw - 16, lineBreak: false });
      doc.font("B").fontSize(13).fillColor(color ?? "#0a0a0a").text(value, x + 8, y + 19, { width: bw - 16, lineBreak: false });
    });
    doc.y = y + 46;
    if (g.noCost > 0) {
      doc.font("R").fontSize(7.5).fillColor("#b45309")
        .text(`${g.noCost} ${g.noCost === 1 ? "product has" : "products have"} no cost price and ${g.noCost === 1 ? "is" : "are"} left out of the gain.`, left, doc.y);
    }
    doc.moveDown(0.6);
  }

  data.sections.forEach((sec, si) => {
    if (si > 0) {
      if (doc.y + 80 > bottom()) {
        doc.addPage();
        doc.y = doc.page.margins.top;
      } else doc.moveDown(1);
    }
    doc.font("B").fontSize(12).fillColor(NAVY).text(sec.title, left, doc.y);
    doc.font("R").fontSize(8.5).fillColor("#555").text(summaryLine(sec.totals));
    doc.moveDown(0.4);
    tableHead();
    let n = 0;
    for (const g of sec.groups) {
      band(`${g.category}  (${g.totals.items} ${g.totals.items === 1 ? "product" : "products"})`);
      g.rows.forEach((r, i) => {
        n++;
        row(
          [String(n), r.bigUnits ? `${r.name}\n= ${r.bigUnits}` : r.name, r.sku, r.unit, qty(r.quantity), naira(r.costKobo), naira(r.priceKobo),
            naira(r.costValueKobo), naira(r.retailValueKobo),
            r.gainEachKobo !== null ? naira(r.gainEachKobo) : "No cost", r.gainKobo !== null ? naira(r.gainKobo) : "",
            day(r.expiryDate), STATUS_LABEL[r.status]],
          {
            shade: i % 2 === 1,
            statusColor: r.status === "OUT" ? "#b91c1c" : r.status === "LOW" ? "#b45309" : undefined,
            gainColor: r.gainEachKobo === null ? "#b45309" : r.gainEachKobo < 0 ? "#b91c1c" : undefined,
          },
        );
      });
      row(
        ["", `${g.category} total`, "", "", qty(g.totals.units), "", "", naira(g.totals.costValueKobo), naira(g.totals.retailValueKobo),
          "", naira(g.totals.gainKobo), "", ""],
        { bold: true, gainColor: gainColor(g.totals.gainKobo) },
      );
      note(gainSentence(g.category, g.totals));
    }
    row(
      ["", `${sec.title} total`, "", "", qty(sec.totals.units), "", "", naira(sec.totals.costValueKobo), naira(sec.totals.retailValueKobo),
        "", naira(sec.totals.gainKobo), "", ""],
      { bold: true, gainColor: gainColor(sec.totals.gainKobo) },
    );
  });

  if (data.sections.length > 1) {
    doc.moveDown(0.8);
    doc.font("B").fontSize(10).fillColor("#0a0a0a").text(gainSentence("Whole shop", data.grand), left);
  }

  // What the money columns mean.
  if (doc.y + 110 > bottom()) {
    doc.addPage();
    doc.y = doc.page.margins.top;
  } else doc.moveDown(1);
  doc.font("B").fontSize(9).fillColor(NAVY).text("What the money columns mean", left);
  doc.moveDown(0.2);
  for (const [term, meaning] of KEY) {
    doc.font("B").fontSize(7.5).fillColor("#111").text(`${term}: `, left, doc.y, { continued: true });
    doc.font("R").fillColor("#444").text(meaning);
  }

  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    // Writing below the bottom margin would make pdfkit start a new page.
    doc.page.margins.bottom = 0;
    doc.font("R").fontSize(7.5).fillColor("#888")
      .text(`Coderswurld Inventory`, left, doc.page.height - 26, { lineBreak: false })
      .text(`Page ${i + 1} of ${range.count}`, left, doc.page.height - 26, { width, align: "right", lineBreak: false });
  }
  doc.end();
  return done;
}

// ── Word ────────────────────────────────────────────────────────────────────

export async function renderDocx(data: StockExport): Promise<Buffer> {
  const d = await import("docx");
  const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, AlignmentType, PageOrientation, ShadingType, Footer, PageNumber, BorderStyle } = d;
  const NAVY = "1D3A8A";
  const size = 15; // 7.5pt, half-points

  const cell = (text: string, o: { bold?: boolean; head?: boolean; right?: boolean; shade?: string; color?: string } = {}) =>
    new TableCell({
      shading: o.head ? { type: ShadingType.CLEAR, fill: NAVY, color: "auto" } : o.shade ? { type: ShadingType.CLEAR, fill: o.shade, color: "auto" } : undefined,
      margins: { top: 40, bottom: 40, left: 60, right: 60 },
      children: [
        new Paragraph({
          alignment: o.right ? AlignmentType.RIGHT : AlignmentType.LEFT,
          children: text.split("\n").map(
            (line, i) =>
              new TextRun({
                text: line,
                break: i > 0 ? 1 : undefined,
                bold: o.bold || o.head,
                size: i > 0 ? size - 2 : size,
                color: o.head ? "FFFFFF" : i > 0 ? "1D4ED8" : o.color,
                font: "Calibri",
              }),
          ),
        }),
      ],
    });

  const HEAD = ["#", "Product", "SKU", "Unit", "On hand", "Cost", "Price", "Value (cost)", "Value (price)", "Gain each", "Total gain", "Expiry", "Status"];
  const RIGHT = new Set([0, 4, 5, 6, 7, 8, 9, 10]);
  const colW = [3, 17, 9, 6, 6, 7, 7, 8, 8, 7, 8, 8, 6]; // percent
  const GREEN = "15803D";
  const RED = "B91C1C";
  const AMBER = "B45309";
  const gainColor = (k: number | null) => (k === null ? AMBER : k < 0 ? RED : GREEN);

  const children: (InstanceType<typeof Paragraph> | InstanceType<typeof Table>)[] = [
    new Paragraph({ children: [new TextRun({ text: data.shopName, bold: true, size: 32, font: "Calibri" })] }),
    new Paragraph({ children: [new TextRun({ text: scopeLine(data), size: 22, font: "Calibri" })] }),
    new Paragraph({
      spacing: { after: 160 },
      children: [new TextRun({ text: `Printed ${stamp(data.generatedAt, data.timezone)} by ${data.generatedBy}`, size: 18, color: "6A6A6A", font: "Calibri" })],
    }),
  ];

  // At a glance: four boxes across the page.
  {
    const g = data.grand;
    const boxes: [string, string, string?][] = [
      ["VALUE AT COST", naira(g.costValueKobo)],
      ["VALUE AT SELLING PRICE", naira(g.retailValueKobo)],
      ["TOTAL GAIN", naira(g.gainKobo), gainColor(g.gainKobo)],
      ["GAIN %", g.gainPct !== null ? pct(g.gainPct) : "", gainColor(g.gainKobo)],
    ];
    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: {
          top: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
          bottom: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
          left: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
          right: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
          insideHorizontal: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
          insideVertical: { style: BorderStyle.SINGLE, size: 24, color: "FFFFFF" },
        },
        rows: [
          new TableRow({
            children: boxes.map(
              ([label, value, color]) =>
                new TableCell({
                  shading: { type: ShadingType.CLEAR, fill: "F1F4FB", color: "auto" },
                  margins: { top: 100, bottom: 100, left: 140, right: 140 },
                  children: [
                    new Paragraph({ children: [new TextRun({ text: label, size: 15, color: "555555", font: "Calibri" })] }),
                    new Paragraph({ children: [new TextRun({ text: value, bold: true, size: 28, color, font: "Calibri" })] }),
                  ],
                }),
            ),
          }),
        ],
      }),
    );
    if (g.noCost > 0) {
      children.push(
        new Paragraph({
          spacing: { before: 80 },
          children: [new TextRun({
            text: `${g.noCost} ${g.noCost === 1 ? "product has" : "products have"} no cost price and ${g.noCost === 1 ? "is" : "are"} left out of the gain.`,
            italics: true, size: 16, color: AMBER, font: "Calibri",
          })],
        }),
      );
    }
  }

  for (const sec of data.sections) {
    children.push(
      new Paragraph({ spacing: { before: 240 }, children: [new TextRun({ text: sec.title, bold: true, size: 26, color: NAVY, font: "Calibri" })] }),
      new Paragraph({
        spacing: { after: 120 },
        children: [new TextRun({
          text: summaryLine(sec.totals),
          size: 18, color: "555555", font: "Calibri",
        })],
      }),
    );
    const bandRow = (text: string) =>
      new TableRow({
        cantSplit: true,
        children: [
          new TableCell({
            columnSpan: HEAD.length,
            shading: { type: ShadingType.CLEAR, fill: "E8EDF8", color: "auto" },
            margins: { top: 50, bottom: 50, left: 80, right: 80 },
            children: [new Paragraph({ children: [new TextRun({ text, bold: true, size: 17, color: NAVY, font: "Calibri" })] })],
          }),
        ],
      });
    const totalCells = (label: string, t: Totals) => [
      new TableRow({
        children: ["", label, "", "", qty(t.units), "", "", naira(t.costValueKobo), naira(t.retailValueKobo), "", naira(t.gainKobo), "", ""].map(
          (x, c) => cell(x, { bold: true, right: RIGHT.has(c), color: c === 10 ? gainColor(t.gainKobo) : undefined }),
        ),
      }),
      // The estimate in words, under each total.
      new TableRow({
        cantSplit: true,
        children: [
          new TableCell({
            columnSpan: HEAD.length,
            margins: { top: 30, bottom: 60, left: 80, right: 80 },
            children: [
              new Paragraph({
                children: [new TextRun({ text: gainSentence(label.replace(/ total$/, ""), t), italics: true, size: 15, color: "4A4A4A", font: "Calibri" })],
              }),
            ],
          }),
        ],
      }),
    ];
    let n = 0;
    const rows = [
      new TableRow({ tableHeader: true, children: HEAD.map((h, i) => cell(h, { head: true, right: RIGHT.has(i) })) }),
      ...sec.groups.flatMap((g) => [
        bandRow(`${g.category}  (${g.totals.items} ${g.totals.items === 1 ? "product" : "products"})`),
        ...g.rows.map((r, i) => {
          n++;
          return new TableRow({
            cantSplit: true,
            children: [String(n), r.bigUnits ? `${r.name}\n= ${r.bigUnits}` : r.name, r.sku, r.unit, qty(r.quantity), naira(r.costKobo), naira(r.priceKobo),
              naira(r.costValueKobo), naira(r.retailValueKobo),
              r.gainEachKobo !== null ? naira(r.gainEachKobo) : "No cost", r.gainKobo !== null ? naira(r.gainKobo) : "",
              day(r.expiryDate), STATUS_LABEL[r.status]].map((t, c) =>
              cell(t, {
                right: RIGHT.has(c),
                shade: i % 2 === 1 ? "F7F8FC" : undefined,
                bold: c === 12 && r.status !== "OK",
                color:
                  c === 12
                    ? r.status === "OUT" ? RED : r.status === "LOW" ? AMBER : undefined
                    : (c === 9 || c === 10) && (r.gainEachKobo === null || r.gainEachKobo < 0)
                      ? gainColor(r.gainEachKobo)
                      : undefined,
              }),
            ),
          });
        }),
        ...totalCells(`${g.category} total`, g.totals),
      ]),
      ...totalCells(`${sec.title} total`, sec.totals),
    ];
    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        columnWidths: colW.map((p) => Math.round((p / 100) * 15398)),
        borders: {
          top: { style: BorderStyle.SINGLE, size: 4, color: "D9DEE8" },
          bottom: { style: BorderStyle.SINGLE, size: 4, color: "D9DEE8" },
          left: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
          right: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
          insideHorizontal: { style: BorderStyle.SINGLE, size: 2, color: "E5E8EF" },
          insideVertical: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" },
        },
        rows,
      }),
    );
  }

  if (data.sections.length > 1) {
    children.push(
      new Paragraph({
        spacing: { before: 240 },
        children: [new TextRun({ text: gainSentence("Whole shop", data.grand), bold: true, size: 20, font: "Calibri" })],
      }),
    );
  }

  // What the money columns mean.
  children.push(
    new Paragraph({
      spacing: { before: 280, after: 80 },
      children: [new TextRun({ text: "What the money columns mean", bold: true, size: 20, color: NAVY, font: "Calibri" })],
    }),
    ...KEY.map(
      ([term, meaning]) =>
        new Paragraph({
          spacing: { after: 40 },
          children: [
            new TextRun({ text: `${term}: `, bold: true, size: 16, font: "Calibri" }),
            new TextRun({ text: meaning, size: 16, color: "444444", font: "Calibri" }),
          ],
        }),
    ),
  );

  const doc = new Document({
    creator: "Coderswurld Inventory",
    title: `${data.shopName} stock record`,
    sections: [
      {
        properties: {
          page: {
            // docx swaps these itself for landscape: give the portrait A4 size.
            size: { orientation: PageOrientation.LANDSCAPE, width: 11906, height: 16838 },
            margin: { top: 720, bottom: 720, left: 720, right: 720 },
          },
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [
                  new TextRun({ text: "Coderswurld Inventory    Page ", size: 15, color: "888888" }),
                  new TextRun({ children: [PageNumber.CURRENT], size: 15, color: "888888" }),
                  new TextRun({ text: " of ", size: 15, color: "888888" }),
                  new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 15, color: "888888" }),
                ],
              }),
            ],
          }),
        },
        children,
      },
    ],
  });
  return Buffer.from(await Packer.toBuffer(doc));
}

/** How many product rows an export holds. */
export function exportRowCount(data: StockExport): number {
  return data.sections.reduce((t, sec) => t + sec.groups.reduce((u, g) => u + g.rows.length, 0), 0);
}
