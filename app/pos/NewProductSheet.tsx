"use client";

import { useState } from "react";
import { AlertCircle, Loader2, PackagePlus, WifiOff, X } from "lucide-react";

import { PRODUCT_UNITS } from "@/lib/constants";

/** What the form hands back: the same fields as the back office's Add product. */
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
}

/**
 * Add a product from the till. Works with or without internet: with no
 * internet it is kept on this computer, can be sold at once, and is sent to
 * the server as soon as the internet is back (see app/pos/catalog.ts).
 *
 * Only the fields a shop needs to start selling. Packs, rolls, wholesale,
 * expiry and pictures can be added later on the full Products page.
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const decimal = PRODUCT_UNITS.find((u) => u.value === unit)?.decimal ?? false;
  const num = (v: string) => Number(v.replace(/,/g, "").trim());

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const sellingPrice = num(price);
    const costPrice = cost.trim() ? num(cost) : 0;
    const openingStock = qty.trim() ? num(qty) : 0;
    const min = minStock.trim() ? num(minStock) : 0;
    if (name.trim().length < 2) return setError("Give the product a name.");
    if (!Number.isFinite(sellingPrice) || sellingPrice <= 0) return setError("Enter the selling price.");
    if (!Number.isFinite(costPrice) || costPrice < 0) return setError("Check the cost price.");
    if (!Number.isFinite(openingStock) || openingStock < 0) return setError("Check the quantity on the shelf.");
    if (!decimal && !Number.isInteger(openingStock)) return setError("Use a whole number for this unit.");
    if (!Number.isFinite(min) || min < 0) return setError("Check the low stock level.");

    setBusy(true);
    setError(null);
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
    });
    if (problem) {
      setError(problem);
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-labelledby="new-product-title">
      <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 shadow-2xl sm:rounded-3xl">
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
          <p className="text-center text-xs text-ink-400">
            Packs, rolls, wholesale prices and expiry can be added later on the Products page.
          </p>
        </form>
      </div>
    </div>
  );
}
