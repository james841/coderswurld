"use client";

import { useState } from "react";
import { AlertCircle, ChevronDown, Loader2, PackagePlus, Plus, Trash2, WifiOff, X } from "lucide-react";

import { PRODUCT_UNITS } from "@/lib/constants";
import { parseMoneyInput } from "@/lib/money";
import { productBusinessRules } from "@/lib/productInput";

/** One of the shop's own selling units (a Bag of 20), prices in naira. */
export interface OwnUnitInput {
  id: string;
  name: string;
  qty: number;
  price: number;
}

/** What the form hands back: the same fields as the back office's Add product, prices in naira. */
export interface NewProductInput {
  name: string;
  sellingPrice: number;
  costPrice: number;
  unit: string;
  categoryId: string | null;
  barcode: string;
  openingStock: number;
  minStock: number;
  department?: "SUPERMARKET" | "PHARMACY";
  wholesalePrice: number;
  wholesaleMinQty: number;
  packQty: number;
  packPrice: number;
  rollQty: number;
  rollPrice: number;
  cartonQty: number;
  cartonPrice: number;
  extraUnits: OwnUnitInput[];
  trackExpiry: boolean;
  /** yyyy-mm-dd, or "" when not tracked. */
  expiryDate: string;
}

interface OwnUnitDraft {
  id: string;
  name: string;
  qty: string;
  price: string;
}

const money = (v: string) => {
  const n = parseMoneyInput(v.trim());
  return v.trim() === "" ? 0 : n;
};
const count = (v: string) => (v.trim() === "" ? 0 : Number(v.replace(/,/g, "").trim()));
const unitId = () => Math.random().toString(36).slice(2, 10);

/**
 * Add a product from the till. Works with or without internet: with no
 * internet it is kept on this computer, can be sold at once, and is sent to
 * the server as soon as the internet is back (see app/pos/catalog.ts).
 *
 * The same fields as the Products page apart from pictures and supplier:
 * price, cost, wholesale, packs, rolls, cartons, the shop's own units and
 * expiry. The same rules are checked here as on the server, so a product
 * saved offline isn't refused later.
 */
export default function NewProductSheet({
  categories,
  departmentsEnabled,
  fixedDepartment,
  seeCost,
  online,
  barcode: startBarcode = "",
  onSave,
  onClose,
}: {
  categories: { id: string; name: string }[];
  departmentsEnabled: boolean;
  /** Someone tied to one counter can only add to that counter. */
  fixedDepartment: "SUPERMARKET" | "PHARMACY" | null;
  seeCost: boolean;
  online: boolean;
  /** Filled in when the form opens from a scan nobody recognised. */
  barcode?: string;
  /** Returns an error to show, or null when saved. */
  onSave: (input: NewProductInput) => Promise<string | null>;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [cost, setCost] = useState("");
  const [unit, setUnit] = useState("pcs");
  const [categoryId, setCategoryId] = useState("");
  const [barcode, setBarcode] = useState(startBarcode);
  const [qty, setQty] = useState("");
  const [minStock, setMinStock] = useState("");
  const [department, setDepartment] = useState<"SUPERMARKET" | "PHARMACY">(fixedDepartment ?? "SUPERMARKET");

  // More ways to sell
  const [moreOpen, setMoreOpen] = useState(false);
  const [wsPrice, setWsPrice] = useState("");
  const [wsQty, setWsQty] = useState("12");
  const [packQty, setPackQty] = useState("");
  const [packPrice, setPackPrice] = useState("");
  const [rollQty, setRollQty] = useState("");
  const [rollPrice, setRollPrice] = useState("");
  const [cartonQty, setCartonQty] = useState("");
  const [cartonPrice, setCartonPrice] = useState("");
  const [ownUnits, setOwnUnits] = useState<OwnUnitDraft[]>([]);

  // Expiry
  const [trackExpiry, setTrackExpiry] = useState(false);
  const [expiryDate, setExpiryDate] = useState("");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const decimal = PRODUCT_UNITS.find((u) => u.value === unit)?.decimal ?? false;
  const unitLabel = PRODUCT_UNITS.find((u) => u.value === unit)?.label.toLowerCase() ?? unit;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const sellingPrice = money(price);
    const costPrice = money(cost);
    const openingStock = count(qty);
    const min = count(minStock);
    const prices = {
      wholesalePrice: money(wsPrice),
      packPrice: money(packPrice),
      rollPrice: money(rollPrice),
      cartonPrice: money(cartonPrice),
    };
    const sizes = {
      wholesaleMinQty: count(wsQty) || 12,
      packQty: count(packQty),
      rollQty: count(rollQty),
      cartonQty: count(cartonQty),
    };
    const own = ownUnits
      .filter((u) => u.name.trim() || u.qty.trim() || u.price.trim())
      .map((u) => ({ id: u.id, name: u.name.trim(), qty: count(u.qty), price: money(u.price) }));

    if (name.trim().length < 2) return setError("Give the product a name.");
    if (!Number.isFinite(sellingPrice) || sellingPrice <= 0) return setError("Enter the selling price.");
    if (!Number.isFinite(costPrice) || costPrice < 0) return setError("Check the cost price.");
    if (!Number.isFinite(openingStock) || openingStock < 0) return setError("Check the quantity on the shelf.");
    if (!decimal && !Number.isInteger(openingStock)) return setError("Use a whole number for this unit.");
    if (!Number.isFinite(min) || min < 0) return setError("Check the low stock level.");
    for (const v of [...Object.values(prices), ...own.map((u) => u.price)]) {
      if (!Number.isFinite(v) || v < 0) return setError("Check the prices under More ways to sell.");
    }
    for (const v of [...Object.values(sizes), ...own.map((u) => u.qty)]) {
      if (!Number.isInteger(v) || v < 0) return setError("Use whole numbers for how many are in a pack, roll, carton or unit.");
    }
    if (trackExpiry && !expiryDate) return setError("Add the expiry date, or untick expiry.");

    // The server's own rules, so a product saved offline isn't refused later.
    const k = (n: number) => Math.round(n * 100);
    const problems = productBusinessRules({
      costPrice: k(costPrice),
      sellingPrice: k(sellingPrice),
      wholesalePrice: k(prices.wholesalePrice),
      wholesaleMinQty: sizes.wholesaleMinQty,
      packQty: sizes.packQty,
      packPrice: k(prices.packPrice),
      rollQty: sizes.rollQty,
      rollPrice: k(prices.rollPrice),
      cartonQty: sizes.cartonQty,
      cartonPrice: k(prices.cartonPrice),
      extraUnits: own.map((u) => ({ ...u, price: k(u.price) })),
      trackExpiry,
      expiryDate: trackExpiry && expiryDate ? new Date(expiryDate) : null,
      name: name.trim(),
    });
    // Selling below cost is only a warning on the Products page; it doesn't block.
    delete problems.costPrice;
    if (Object.keys(problems).length > 0) {
      setFieldErrors(problems);
      setMoreOpen(true);
      return setError(Object.values(problems)[0]);
    }

    setBusy(true);
    setError(null);
    setFieldErrors({});
    const problem = await onSave({
      name: name.trim(),
      sellingPrice,
      costPrice,
      unit,
      categoryId: categoryId || null,
      barcode: barcode.trim(),
      openingStock,
      minStock: min,
      ...(departmentsEnabled ? { department: fixedDepartment ?? department } : {}),
      ...prices,
      ...sizes,
      extraUnits: own,
      trackExpiry,
      expiryDate: trackExpiry ? expiryDate : "",
    });
    if (problem) {
      setError(problem);
      setBusy(false);
    }
  }

  const bulkRow = (
    label: string,
    key: "pack" | "roll" | "carton",
    q: string,
    setQ: (v: string) => void,
    p: string,
    setP: (v: string) => void,
  ) => (
    <div className="grid grid-cols-2 gap-3">
      <label className="block">
        <span className="label">{label}: how many in one</span>
        <input value={q} onChange={(e) => setQ(e.target.value)} className="input tabular" inputMode="numeric" placeholder="e.g. 12" aria-invalid={Boolean(fieldErrors[`${key}Qty`]) || undefined} />
      </label>
      <label className="block">
        <span className="label">Price of one {key} (₦)</span>
        <input value={p} onChange={(e) => setP(e.target.value)} className="input tabular" inputMode="decimal" placeholder="0" aria-invalid={Boolean(fieldErrors[`${key}Price`]) || undefined} />
      </label>
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-labelledby="new-product-title">
      <div className="max-h-[94dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 shadow-2xl sm:rounded-3xl">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex size-10 items-center justify-center rounded-2xl bg-navy-900 text-white">
              <PackagePlus className="size-5" aria-hidden />
            </span>
            <div>
              <h2 id="new-product-title" className="text-lg font-extrabold text-ink-950">New product</h2>
              <p className="text-xs text-ink-500">Ready to sell as soon as you save.</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-full p-2 text-ink-500 hover:bg-ink-50" aria-label="Close">
            <X className="size-5" />
          </button>
        </div>

        {!online ? (
          <p className="mb-4 flex items-start gap-2 rounded-lg bg-navy-50 px-3 py-2 text-sm text-navy-800">
            <WifiOff className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>No internet. The product is saved on this computer and sent to the system when the internet is back.</span>
          </p>
        ) : null}

        <form onSubmit={submit} className="space-y-3" noValidate>
          <label className="block">
            <span className="label">Product name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} className="input" autoFocus maxLength={160} placeholder="e.g. Peak Milk Sachet 14g" />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="label">Selling price (₦)</span>
              <input value={price} onChange={(e) => setPrice(e.target.value)} className="input tabular" inputMode="decimal" placeholder="0" />
            </label>
            {seeCost ? (
              <label className="block">
                <span className="label">Cost price (₦)</span>
                <input value={cost} onChange={(e) => setCost(e.target.value)} className="input tabular" inputMode="decimal" placeholder="Optional" />
              </label>
            ) : (
              <div />
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="label">Sold by</span>
              <select value={unit} onChange={(e) => setUnit(e.target.value)} className="select">
                {PRODUCT_UNITS.map((u) => (
                  <option key={u.value} value={u.value}>
                    {u.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="label">Category</span>
              <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className="select">
                <option value="">No category</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="label">Quantity on the shelf now</span>
              <input value={qty} onChange={(e) => setQty(e.target.value)} className="input tabular" inputMode={decimal ? "decimal" : "numeric"} placeholder="0" />
            </label>
            <label className="block">
              <span className="label">Warn me when it falls to</span>
              <input value={minStock} onChange={(e) => setMinStock(e.target.value)} className="input tabular" inputMode="decimal" placeholder="Optional" />
            </label>
          </div>

          <label className="block">
            <span className="label">Barcode</span>
            <input value={barcode} onChange={(e) => setBarcode(e.target.value)} className="input" maxLength={64} placeholder="Scan or type it (optional)" />
          </label>

          {departmentsEnabled && !fixedDepartment ? (
            <fieldset>
              <legend className="label">Counter</legend>
              <div className="mt-1 grid grid-cols-2 gap-2">
                {(["SUPERMARKET", "PHARMACY"] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDepartment(d)}
                    className={`rounded-xl border px-3 py-2 text-sm font-semibold ${
                      department === d ? "border-navy-700 bg-navy-700 text-white" : "border-hairline bg-white text-ink-800"
                    }`}
                  >
                    {d === "SUPERMARKET" ? "Supermarket" : "Pharmacy"}
                  </button>
                ))}
              </div>
            </fieldset>
          ) : null}

          {/* ── More ways to sell ─────────────────────────────────────────── */}
          <div className="rounded-2xl border border-hairline">
            <button
              type="button"
              onClick={() => setMoreOpen((v) => !v)}
              className="flex w-full items-center justify-between px-4 py-3 text-left"
              aria-expanded={moreOpen}
            >
              <span>
                <span className="block text-sm font-bold text-ink-900">More ways to sell</span>
                <span className="block text-xs text-ink-500">Wholesale, packs, rolls, cartons and your own units</span>
              </span>
              <ChevronDown className={`size-5 text-ink-500 transition ${moreOpen ? "rotate-180" : ""}`} />
            </button>
            {moreOpen ? (
              <div className="space-y-3 border-t border-hairline px-4 py-3">
                <div className="grid grid-cols-2 gap-3">
                  <label className="block">
                    <span className="label">Wholesale starts from</span>
                    <input value={wsQty} onChange={(e) => setWsQty(e.target.value)} className="input tabular" inputMode="numeric" placeholder="12" />
                  </label>
                  <label className="block">
                    <span className="label">Price for all of them (₦)</span>
                    <input value={wsPrice} onChange={(e) => setWsPrice(e.target.value)} className="input tabular" inputMode="decimal" placeholder="Optional" aria-invalid={Boolean(fieldErrors.wholesalePrice) || undefined} />
                  </label>
                </div>
                {bulkRow("Pack", "pack", packQty, setPackQty, packPrice, setPackPrice)}
                {bulkRow("Roll", "roll", rollQty, setRollQty, rollPrice, setRollPrice)}
                {bulkRow("Carton", "carton", cartonQty, setCartonQty, cartonPrice, setCartonPrice)}

                <div>
                  <p className="label">Your own units (Bag, Crate, Dozen…)</p>
                  <div className="space-y-2">
                    {ownUnits.map((u, i) => (
                      <div key={u.id} className="grid grid-cols-[1fr_5rem_6.5rem_auto] items-center gap-2">
                        <input
                          value={u.name}
                          onChange={(e) => setOwnUnits((list) => list.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                          className="input"
                          placeholder="Name, e.g. Bag"
                          maxLength={30}
                          aria-label="Unit name"
                          aria-invalid={Boolean(fieldErrors[`extraUnits.${i}`]) || undefined}
                        />
                        <input
                          value={u.qty}
                          onChange={(e) => setOwnUnits((list) => list.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))}
                          className="input tabular"
                          inputMode="numeric"
                          placeholder={`${unitLabel} in it`}
                          aria-label="How many in one"
                        />
                        <input
                          value={u.price}
                          onChange={(e) => setOwnUnits((list) => list.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))}
                          className="input tabular"
                          inputMode="decimal"
                          placeholder="Price ₦"
                          aria-label="Price of one"
                        />
                        <button
                          type="button"
                          onClick={() => setOwnUnits((list) => list.filter((_, j) => j !== i))}
                          className="rounded-lg p-2 text-ink-400 hover:bg-bad-50 hover:text-bad-700"
                          aria-label={`Remove ${u.name || "this unit"}`}
                        >
                          <Trash2 className="size-4" />
                        </button>
                      </div>
                    ))}
                    {ownUnits.length < 8 ? (
                      <button
                        type="button"
                        onClick={() => setOwnUnits((list) => [...list, { id: unitId(), name: "", qty: "", price: "" }])}
                        className="flex items-center gap-1.5 text-sm font-semibold text-navy-700 hover:underline"
                      >
                        <Plus className="size-4" /> Add your own unit
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          {/* ── Expiry ────────────────────────────────────────────────────── */}
          <div className="rounded-2xl border border-hairline px-4 py-3">
            <label className="flex items-center gap-2.5">
              <input type="checkbox" checked={trackExpiry} onChange={(e) => setTrackExpiry(e.target.checked)} className="size-4 accent-navy-700" />
              <span className="text-sm font-bold text-ink-900">Track expiry for this product</span>
            </label>
            {trackExpiry ? (
              <label className="mt-3 block">
                <span className="label">Expiry date of what&rsquo;s on the shelf</span>
                <input type="date" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} className="input max-w-xs" aria-invalid={Boolean(fieldErrors.expiryDate) || undefined} />
              </label>
            ) : null}
          </div>

          {error ? (
            <p className="flex items-start gap-2 rounded-lg bg-bad-50 px-3 py-2 text-sm text-bad-700" role="alert">
              <AlertCircle className="mt-0.5 size-4 shrink-0" />
              <span>{error}</span>
            </p>
          ) : null}

          <div className="flex gap-2 pt-1">
            <button type="button" onClick={onClose} className="btn btn-outline flex-1" disabled={busy}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary flex-[2]" disabled={busy}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : "Save product"}
            </button>
          </div>
          <p className="text-center text-xs text-ink-400">A picture and supplier can be added later on the Products page.</p>
        </form>
      </div>
    </div>
  );
}
