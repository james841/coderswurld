"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Pencil, Plus, X } from "lucide-react";

import { Barcode } from "@/components/Barcode";
import { productListUrl, rememberEditedProduct } from "@/lib/productListReturn";
import { useBarcodeScanner } from "./useBarcodeScanner";
import { PRODUCT_UNITS } from "@/lib/constants";
import { formatNaira, marginPercent, markupPercent, parseMoneyInput } from "@/lib/money";
import { ProductInputSchema, productBusinessRules } from "@/lib/productInput";

/**
 * The add / edit product form.
 *
 * VALIDATION RUNS THE API'S OWN SCHEMA
 * ------------------------------------
 * `ProductInputSchema` is imported straight from `lib/productInput.ts` and run on
 * the client before anything is sent. That is the whole reason the schema lives
 * outside the route: a form with its own idea of what's valid drifts from the
 * server within a week, and the symptom is a red message under the wrong field
 * after a round trip. Here the form decides nothing the server doesn't.
 *
 * The cross-field checks in `productBusinessRules` run too, so "you entered a
 * cost but no selling price" appears instantly rather than on save.
 *
 * MONEY IS TEXT UNTIL IT ISN'T
 * ----------------------------
 * Prices are held as the string the person typed ("1,250.50", "₦1250") and only
 * become integer kobo inside the schema. Holding them as numbers would fight the
 * person mid-keystroke — typing "1250." into a number field is a losing battle.
 */
export interface ProductFormValues {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  unit: string;
  packSize: string | null;
  description: string | null;
  costPriceKobo: number;
  sellingPriceKobo: number;
  wholesalePriceKobo: number;
  wholesaleMinQty: number;
  packQty?: number;
  packPriceKobo?: number;
  rollQty?: number;
  rollPriceKobo?: number;
  cartonQty?: number;
  cartonPriceKobo?: number;
  /** The shop's own selling units (Bag, Crate...). */
  extraUnits?: { id: string; name: string; qty: number; priceKobo: number }[];
  minStock: number;
  trackExpiry: boolean;
  expiryDate: string | null;
  imageThumb: string | null;
  categoryId: string | null;
  supplierId: string | null;
  department: string;
}

interface FormState {
  department: "SUPERMARKET" | "PHARMACY";
  name: string;
  sku: string;
  barcode: string;
  categoryId: string;
  supplierId: string;
  unit: string;
  packSize: string;
  description: string;
  costPrice: string;
  sellingPrice: string;
  wholesalePrice: string;
  wholesaleMinQty: string;
  packQty: string;
  packPrice: string;
  rollQty: string;
  rollPrice: string;
  cartonQty: string;
  cartonPrice: string;
  /** The shop's own selling units, as typed. */
  ownUnits: OwnUnitDraft[];
  minStock: string;
  openingStock: string;
  trackExpiry: boolean;
  expiryDate: string;
  imageThumb: string;
}

const BLANK: FormState = {
  department: "SUPERMARKET",
  name: "",
  sku: "",
  barcode: "",
  categoryId: "",
  supplierId: "",
  unit: "pcs",
  packSize: "",
  description: "",
  costPrice: "",
  sellingPrice: "",
  wholesalePrice: "",
  wholesaleMinQty: "",
  packQty: "",
  packPrice: "",
  rollQty: "",
  rollPrice: "",
  cartonQty: "",
  cartonPrice: "",
  ownUnits: [],
  minStock: "0",
  openingStock: "",
  trackExpiry: false,
  expiryDate: "",
  imageThumb: "",
};

function seedFrom(product: ProductFormValues): FormState {
  const naira = (kobo: number) => (kobo > 0 ? String(kobo / 100) : "");
  return {
    department: product.department === "PHARMACY" ? "PHARMACY" : "SUPERMARKET",
    name: product.name,
    sku: product.sku ?? "",
    barcode: product.barcode ?? "",
    categoryId: product.categoryId ?? "",
    supplierId: product.supplierId ?? "",
    unit: product.unit,
    packSize: product.packSize ?? "",
    description: product.description ?? "",
    costPrice: naira(product.costPriceKobo),
    sellingPrice: naira(product.sellingPriceKobo),
    wholesalePrice: naira(product.wholesalePriceKobo),
    // Only shown when the product is sold wholesale, so a blank box means "not set".
    wholesaleMinQty: product.wholesalePriceKobo > 0 ? String(product.wholesaleMinQty) : "",
    packQty: product.packQty ? String(product.packQty) : "",
    packPrice: naira(product.packPriceKobo ?? 0),
    rollQty: product.rollQty ? String(product.rollQty) : "",
    rollPrice: naira(product.rollPriceKobo ?? 0),
    cartonQty: product.cartonQty ? String(product.cartonQty) : "",
    cartonPrice: naira(product.cartonPriceKobo ?? 0),
    ownUnits: (product.extraUnits ?? []).map((u) => ({
      id: u.id,
      name: u.name,
      qty: String(u.qty),
      price: naira(u.priceKobo),
    })),
    minStock: String(product.minStock),
    openingStock: "",
    trackExpiry: product.trackExpiry,
    expiryDate: product.expiryDate ? product.expiryDate.slice(0, 10) : "",
    imageThumb: product.imageThumb ?? "",
  };
}

/** Which form value each input holds, so a stray scan can be taken back out. */
const FIELD_BY_ID: Record<string, keyof FormState> = {
  "pf-name": "name",
  "pf-sku": "sku",
  "pf-barcode": "barcode",
  "pf-pack": "packSize",
  "pf-desc": "description",
  "pf-cost": "costPrice",
  "pf-selling": "sellingPrice",
  "pf-wholesale": "wholesalePrice",
  "pf-wholesale-qty": "wholesaleMinQty",
  "pf-pack-qty": "packQty",
  "pf-pack-price": "packPrice",
  "pf-roll-qty": "rollQty",
  "pf-roll-price": "rollPrice",
  "pf-carton-qty": "cartonQty",
  "pf-carton-price": "cartonPrice",
  "pf-minstock": "minStock",
  "pf-opening": "openingStock",
};

export function ProductForm({
  mode,
  product,
  categories: initialCategories,
  suppliers: initialSuppliers,
  canCost,
  departments,
}: {
  mode: "create" | "edit";
  /**
   * Present when the shop runs separate Supermarket and Pharmacy departments.
   * `locked` is set for someone limited to one department: the choice is
   * shown but fixed.
   */
  departments?: { locked: "SUPERMARKET" | "PHARMACY" | null };
  /** Present in edit mode. */
  product?: ProductFormValues;
  categories: { id: string; name: string }[];
  suppliers: { id: string; name: string }[];
  /** Without PRODUCTS_COST_VIEW the cost field is absent, not merely hidden —
   *  so a submit never writes a price the person can't see. */
  canCost: boolean;
}) {
  const router = useRouter();
  const editing = mode === "edit";
  const productId = product?.id;

  const [form, setForm] = useState<FormState>(
    product
      ? seedFrom(product)
      : { ...BLANK, department: departments?.locked ?? BLANK.department },
  );
  const [categories, setCategories] = useState(initialCategories);
  const [suppliers, setSuppliers] = useState(initialSuppliers);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [duplicate, setDuplicate] = useState<{ id: string; name: string } | null>(null);

  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!editing) nameRef.current?.focus();
  }, [editing]);

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
    // Clear the message the moment the field is touched; a stale error under a
    // field the person just fixed is worse than no error.
    setErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  // ── Live money readouts ───────────────────────────────────────────────────
  const costKobo = useMemo(() => kobo(form.costPrice), [form.costPrice]);
  const sellingKobo = useMemo(() => kobo(form.sellingPrice), [form.sellingPrice]);
  const wholesaleKobo = useMemo(() => kobo(form.wholesalePrice), [form.wholesalePrice]);

  const margin = canCost && costKobo > 0 && sellingKobo > 0
    ? marginPercent(costKobo, sellingKobo)
    : null;
  const markup = canCost && costKobo > 0 && sellingKobo > 0
    ? markupPercent(costKobo, sellingKobo)
    : null;
  // Not an error — clearance is real. A quiet note the person can ignore.
  const sellingBelowCost =
    canCost && costKobo > 0 && sellingKobo > 0 && sellingKobo < costKobo;

  // ── Hardware scanner ──────────────────────────────────────────────────────
  // A scanner types the code very fast and then presses Enter. Wherever the
  // cursor is, the code belongs in the Barcode box: if the digits landed in
  // another box (Name has the cursor when the page opens), take them back out.
  // The hook swallows the scanner's Enter, so a scan can never save the form.
  const [scanned, setScanned] = useState<string | null>(null);
  useBarcodeScanner(
    (code) => {
      const active = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
      const key = active?.id ? FIELD_BY_ID[active.id] : undefined;
      setForm((prev) => {
        const next = { ...prev, barcode: code };
        if (key && key !== "barcode") {
          const current = String(prev[key] ?? "");
          if (current.endsWith(code)) {
            (next as Record<string, unknown>)[key] = current.slice(0, -code.length);
          }
        }
        return next;
      });
      setErrors((prev) => {
        if (!prev.barcode) return prev;
        const rest = { ...prev };
        delete rest.barcode;
        return rest;
      });
      setScanned(code);
      // Send the cursor where the next thing is typed.
      const nextField = !form.name.trim() || key === "name" ? "pf-name" : "pf-selling";
      requestAnimationFrame(() => document.getElementById(nextField)?.focus());
    },
    { maxInterKeyMs: 60 },
  );
  useEffect(() => {
    if (!scanned) return;
    const t = setTimeout(() => setScanned(null), 2500);
    return () => clearTimeout(t);
  }, [scanned]);

  // ── Barcode duplicate probe ───────────────────────────────────────────────
  // The server is the authority (it refuses a clash on save), but finding out
  // here means the person isn't mid-save when they learn the code is taken.
  useEffect(() => {
    const code = form.barcode.trim();
    if (code.length < 4) {
      setDuplicate(null);
      return;
    }
    const controller = new AbortController();
    const id = setTimeout(async () => {
      try {
        const res = await fetch(`/api/products/lookup?barcode=${encodeURIComponent(code)}`, {
          signal: controller.signal,
        });
        if (!res.ok) return;
        const data = (await res.json()) as { product: { id: string; name: string } | null };
        setDuplicate(data.product && data.product.id !== productId ? data.product : null);
      } catch {
        /* A failed probe is not worth a message; save still checks. */
      }
    }, 400);
    return () => {
      clearTimeout(id);
      controller.abort();
    };
  }, [form.barcode, productId]);

  // ── Submit ────────────────────────────────────────────────────────────────
  async function save(again: boolean) {
    setProblem(null);

    const payload: Record<string, unknown> = {
      ...(departments ? { department: form.department } : {}),
      name: form.name,
      sku: form.sku,
      barcode: form.barcode,
      categoryId: form.categoryId,
      supplierId: form.supplierId,
      unit: form.unit,
      packSize: form.packSize,
      description: form.description,
      sellingPrice: form.sellingPrice,
      wholesalePrice: form.wholesalePrice,
      wholesaleMinQty: form.wholesaleMinQty.trim() || "12",
      packQty: form.packQty.trim() || "0",
      packPrice: form.packPrice,
      rollQty: form.rollQty.trim() || "0",
      rollPrice: form.rollPrice,
      cartonQty: form.cartonQty.trim() || "0",
      cartonPrice: form.cartonPrice,
      extraUnits: form.ownUnits.map((u) => ({ id: u.id, name: u.name, qty: u.qty.trim() || "0", price: u.price })),
      minStock: form.minStock,
      trackExpiry: form.trackExpiry,
      expiryDate: form.expiryDate,
      imageThumb: form.imageThumb,
    };
    // Cost is only ever sent by someone allowed to see it, so a blind submit
    // can't quietly zero a price on edit or invent one on create.
    if (canCost) payload.costPrice = form.costPrice;
    // Stock is seeded once, at create. Afterwards it moves through the ledger.
    if (!editing) payload.openingStock = form.openingStock;

    const parsed = ProductInputSchema.safeParse(payload);
    if (!parsed.success) {
      setErrors(zodFields(parsed.error));
      setProblem("Check the highlighted fields.");
      return;
    }

    const rules = productBusinessRules(parsed.data);
    if (Object.keys(rules).length > 0) {
      setErrors(rules);
      setProblem("A couple of things need fixing first.");
      return;
    }

    setSaving(true);
    try {
      const res = await fetch(
        editing ? `/api/products/${productId}` : "/api/products",
        {
          method: editing ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );

      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as
          | { error?: string; fields?: Record<string, string> }
          | null;
        if (body?.fields) setErrors(body.fields);
        setProblem(body?.error ?? "Couldn't save this product.");
        setSaving(false);
        return;
      }

      if (again) {
        setForm(BLANK);
        setErrors({});
        setSaving(false);
        nameRef.current?.focus();
        router.refresh();
        return;
      }

      // Back to the same page of the list, scrolled to this product.
      if (editing && productId) rememberEditedProduct(productId);
      // Going to the list loads it fresh from the server. A refresh() on top
      // would load it a second time and undo the scroll to this product.
      router.push(editing ? productListUrl() : "/products");
      if (!editing) router.refresh();
    } catch {
      setProblem("Couldn't reach the server. Check your connection and try again.");
      setSaving(false);
    }
  }

  // The wholesale price is for the whole lot, so compare it with buying that many singly.
  const lotQty = Math.max(1, Number(form.wholesaleMinQty) || 1);
  const priceHint =
    wholesaleKobo > 0 && sellingKobo > 0 && wholesaleKobo > sellingKobo * lotQty
      ? `This is more than buying ${lotQty} one by one. Enter the price for all ${lotQty} together.`
      : "";

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save(false);
      }}
      onKeyDown={(e) => {
        // Enter in a box never saves: slow scanners and quick fingers both
        // press it, and a half-filled product is worse than one extra click.
        // Ctrl+Enter (Cmd+Enter on a Mac) still saves from the keyboard.
        if (e.key !== "Enter") return;
        const target = e.target as HTMLElement;
        if (target.tagName !== "INPUT") return;
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) {
          void save(false);
          return;
        }
        if (target.id === "pf-barcode") {
          document.getElementById(form.name.trim() ? "pf-selling" : "pf-name")?.focus();
        }
      }}
      className="pb-24"
    >
      {problem && (
        <div className="card mb-4 border-bad-200 bg-bad-50 px-4 py-3 text-sm text-bad-700">
          {problem}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        {/* ── Left: the details ───────────────────────────────────────────── */}
        <div className="space-y-4 lg:col-span-2">
          <section className="card card-pad">
            <h2 className="section-title mb-3">What it is</h2>

            <div className="space-y-3.5">
              <Field label="Product name" htmlFor="pf-name" error={errors.name}>
                <input
                  ref={nameRef}
                  id="pf-name"
                  className="input"
                  value={form.name}
                  onChange={(e) => set("name", e.target.value)}
                  placeholder="e.g. Golden Penny Semovita 1kg"
                  aria-invalid={Boolean(errors.name)}
                  autoComplete="off"
                />
              </Field>

              <div className="grid gap-3.5 sm:grid-cols-2">
                <Field
                  label="Stock code (SKU)"
                  htmlFor="pf-sku"
                  error={errors.sku}
                  hint={
                    editing
                      ? "Leave it as it is to keep the current code."
                      : "Leave blank and we'll make one."
                  }
                >
                  <input
                    id="pf-sku"
                    className="input"
                    value={form.sku}
                    onChange={(e) => set("sku", e.target.value.toUpperCase())}
                    placeholder="SEMO-1KG"
                    aria-invalid={Boolean(errors.sku)}
                    autoComplete="off"
                  />
                </Field>

                <Field
                  label="Barcode"
                  htmlFor="pf-barcode"
                  error={errors.barcode}
                  hint="Scan it, or type the number under the bars."
                >
                  <input
                    id="pf-barcode"
                    className="input"
                    value={form.barcode}
                    onChange={(e) => set("barcode", e.target.value.trim())}
                    // Select what's there, so a new scan replaces it instead of adding on.
                    onFocus={(e) => e.currentTarget.select()}
                    placeholder="6151100012345"
                    aria-invalid={Boolean(errors.barcode)}
                    inputMode="numeric"
                    autoComplete="off"
                  />
                  {scanned && (
                    <p className="mt-1 text-xs font-semibold text-good-700" role="status">
                      Scanned {scanned}
                    </p>
                  )}
                </Field>
              </div>

              {duplicate && (
                <div className="rounded-lg border border-warn-200 bg-warn-50 px-3 py-2 text-sm text-warn-700">
                  <span className="font-semibold">{duplicate.name}</span> already uses
                  this barcode.{" "}
                  <a
                    href={`/products/${duplicate.id}/edit`}
                    className="font-semibold underline"
                  >
                    Open it
                  </a>{" "}
                  if you meant to change that product instead.
                </div>
              )}

              {departments ? (
                <fieldset>
                  <legend className="label">Department</legend>
                  <div className="grid grid-cols-2 gap-2">
                    {(["SUPERMARKET", "PHARMACY"] as const).map((d) => {
                      const on = form.department === d;
                      const disabled = departments.locked !== null && departments.locked !== d;
                      return (
                        <button
                          key={d}
                          type="button"
                          disabled={disabled}
                          onClick={() => setForm((f) => ({ ...f, department: d }))}
                          aria-pressed={on}
                          className={`rounded-xl border-2 px-3 py-2.5 text-left text-sm font-bold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                            on
                              ? d === "PHARMACY"
                                ? "border-good-700 bg-good-50 text-good-700"
                                : "border-navy-700 bg-navy-50 text-navy-800"
                              : "border-hairline text-ink-600 hover:border-ink-300"
                          }`}
                        >
                          {d === "PHARMACY" ? "Pharmacy" : "Supermarket"}
                          <span className="block text-xs font-medium opacity-80">
                            {d === "PHARMACY" ? "Drugs and health items" : "Groceries and household"}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-1.5 text-xs text-ink-500">
                    Only cashiers assigned to this department will see it at the till.
                  </p>
                </fieldset>
              ) : null}

              <div className="grid gap-3.5 sm:grid-cols-2">
                <Field label="Category" htmlFor="pf-category" error={errors.categoryId}>
                  <QuickSelect
                    id="pf-category"
                    value={form.categoryId}
                    onChange={(v) => set("categoryId", v)}
                    options={categories}
                    placeholder="Uncategorised"
                    allowCreate
                    createLabel="New category"
                    newPrompt="Name the category"
                    endpoint="/api/products/categories"
                    extract={(body) => (body as { category: { id: string; name: string } }).category}
                    onCreated={(c) => setCategories((prev) => [...prev, c])}
                  />
                </Field>

                <Field
                  label="Where it was bought"
                  htmlFor="pf-supplier"
                  error={errors.supplierId}
                  hint="The market, shop or supplier these came from."
                >
                  <QuickSelect
                    id="pf-supplier"
                    value={form.supplierId}
                    onChange={(v) => set("supplierId", v)}
                    options={suppliers}
                    placeholder="Not recorded"
                    allowCreate
                    createLabel="New place"
                    newPrompt="Name the market or supplier"
                    endpoint="/api/products/suppliers"
                    extract={(body) => (body as { supplier: { id: string; name: string } }).supplier}
                    onCreated={(s) => setSuppliers((prev) => [...prev, s])}
                  />
                </Field>
              </div>

              <div className="grid gap-3.5 sm:grid-cols-2">
                <Field label="Sold by" htmlFor="pf-unit" error={errors.unit}>
                  <select
                    id="pf-unit"
                    className="select"
                    value={form.unit}
                    onChange={(e) => set("unit", e.target.value)}
                  >
                    {PRODUCT_UNITS.map((u) => (
                      <option key={u.value} value={u.value}>
                        {u.label}
                      </option>
                    ))}
                  </select>
                </Field>

                <Field
                  label="Pack size"
                  htmlFor="pf-pack"
                  error={errors.packSize}
                  hint="Optional — e.g. “1kg”, “12 per carton”."
                >
                  <input
                    id="pf-pack"
                    className="input"
                    value={form.packSize}
                    onChange={(e) => set("packSize", e.target.value)}
                    placeholder="1kg"
                    autoComplete="off"
                  />
                </Field>
              </div>

              <Field label="Description" htmlFor="pf-desc" error={errors.description}>
                <textarea
                  id="pf-desc"
                  className="textarea"
                  rows={3}
                  value={form.description}
                  onChange={(e) => set("description", e.target.value)}
                  placeholder="Anything worth noting for staff — brand, size, shelf."
                />
              </Field>
            </div>
          </section>

          {/* ── Prices ────────────────────────────────────────────────────── */}
          <section className="card card-pad">
            <h2 className="section-title mb-3">Prices</h2>
            <p className="-mt-1.5 mb-3.5 text-sm text-ink-500">
              All in naira. The selling price is what the till charges; the
              wholesale price applies from the quantity you set.
            </p>

            <div className="grid gap-3.5 sm:grid-cols-2">
              {canCost && (
                <Field label="Cost price" htmlFor="pf-cost" error={errors.costPrice}>
                  <MoneyInput
                    id="pf-cost"
                    value={form.costPrice}
                    onChange={(v) => set("costPrice", v)}
                    placeholder="0"
                    invalid={Boolean(errors.costPrice)}
                  />
                </Field>
              )}

              <Field
                label="Selling price"
                htmlFor="pf-selling"
                error={errors.sellingPrice}
                hint={
                  margin !== null
                    ? `Margin ${margin.toFixed(0)}%${
                        markup !== null ? ` · markup ${markup.toFixed(0)}%` : ""
                      }`
                    : undefined
                }
              >
                <MoneyInput
                  id="pf-selling"
                  value={form.sellingPrice}
                  onChange={(v) => set("sellingPrice", v)}
                  placeholder="0"
                  invalid={Boolean(errors.sellingPrice)}
                />
              </Field>
            </div>

            {sellingBelowCost && (
              <p className="mt-2 text-sm text-warn-700">
                You&apos;re selling this below what it cost. That&apos;s fine for
                clearance — just make sure it&apos;s what you meant.
              </p>
            )}

            {/* ── Selling in bulk: optional. A product can be sold by the
                unit only, or also as a wholesale lot and/or a whole pack. ── */}
            <div className="mt-4 rounded-xl border border-hairline bg-canvas/60 p-3.5">
              <p className="text-sm font-semibold text-ink-900">Sell in bulk too? (optional)</p>
              <p className="mt-0.5 text-xs text-ink-500">
                Leave this empty if you only sell this one by one. Prices here are for the{" "}
                <strong className="text-ink-700">whole</strong> wholesale, bag, carton or crate, not each.
              </p>

              <BulkRow
                tone="brand"
                title="Wholesale"
                qtyId="pf-wholesale-qty"
                priceId="pf-wholesale"
                qty={form.wholesaleMinQty}
                price={form.wholesalePrice}
                unit={unitLabel(form.unit)}
                unitPrice={form.sellingPrice}
                qtyLabel="How many make one wholesale"
                priceLabel="Price for one wholesale"
                qtyError={errors.wholesaleMinQty}
                priceError={errors.wholesalePrice || priceHint || undefined}
                onQty={(v) => set("wholesaleMinQty", v)}
                onPrice={(v) => set("wholesalePrice", v)}
              />
              <UnitsEditor
                form={form}
                errors={errors}
                unit={unitLabel(form.unit)}
                onChange={(patch) => {
                  setForm((prev) => ({ ...prev, ...patch }));
                  setErrors((prev) => {
                    const next = { ...prev };
                    for (const k of Object.keys(next)) {
                      if (/^(pack|roll|carton)(Qty|Price)$|^extraUnits/.test(k)) delete next[k];
                    }
                    return next;
                  });
                }}
              />
            </div>
          </section>

          {/* ── Stock ─────────────────────────────────────────────────────── */}
          <section className="card card-pad">
            <h2 className="section-title mb-3">Stock</h2>

            <div className="grid gap-3.5 sm:grid-cols-2">
              <Field
                label="Warn me when it drops to"
                htmlFor="pf-minstock"
                error={errors.minStock}
                hint="0 turns the low-stock warning off for this product."
              >
                <div className="flex items-center gap-2">
                  <input
                    id="pf-minstock"
                    className="input"
                    value={form.minStock}
                    onChange={(e) => set("minStock", e.target.value)}
                    inputMode="decimal"
                    aria-invalid={Boolean(errors.minStock)}
                  />
                  <span className="shrink-0 text-sm text-ink-500">
                    {unitLabel(form.unit)}
                  </span>
                </div>
              </Field>

              {!editing && (
                <Field
                  label="How many do you have now?"
                  htmlFor="pf-opening"
                  error={errors.openingStock}
                  hint="Counted once, today. Later changes go through stock movements."
                >
                  <div className="flex items-center gap-2">
                    <input
                      id="pf-opening"
                      className="input"
                      value={form.openingStock}
                      onChange={(e) => set("openingStock", e.target.value)}
                      placeholder="0"
                      inputMode="decimal"
                      aria-invalid={Boolean(errors.openingStock)}
                    />
                    <span className="shrink-0 text-sm text-ink-500">
                      {unitLabel(form.unit)}
                    </span>
                  </div>
                </Field>
              )}
            </div>

            <label className="mt-3.5 flex cursor-pointer items-start gap-3 rounded-lg border border-ink-200 p-3">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-brand-700"
                checked={form.trackExpiry}
                onChange={(e) => {
                  const on = e.target.checked;
                  set("trackExpiry", on);
                  if (!on) set("expiryDate", "");
                }}
              />
              <span>
                <span className="block text-sm font-semibold text-ink-800">
                  This product expires
                </span>
                <span className="mt-0.5 block text-sm text-ink-500">
                  We&apos;ll warn you before the date, and list it under Expiring
                  soon.
                </span>
              </span>
            </label>

            {form.trackExpiry && (
              <div className="mt-3.5">
                <Field label="Expiry date" htmlFor="pf-expiry" error={errors.expiryDate}>
                  <input
                    id="pf-expiry"
                    type="date"
                    className="input sm:max-w-xs"
                    value={form.expiryDate}
                    onChange={(e) => set("expiryDate", e.target.value)}
                    aria-invalid={Boolean(errors.expiryDate)}
                  />
                </Field>
              </div>
            )}
          </section>
        </div>

        {/* ── Right: what the shelf label will look like ───────────────────── */}
        <aside className="lg:sticky lg:top-4 lg:self-start">
          <section className="card card-pad">
            <h2 className="section-title mb-3">Preview</h2>

            <div className="flex gap-3">
              <ThumbPicker
                value={form.imageThumb}
                onChange={(v) => set("imageThumb", v)}
              />
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-ink-900">
                  {form.name.trim() || "Product name"}
                </p>
                <p className="tabular mt-0.5 text-lg font-bold text-ink-950">
                  {sellingKobo > 0 ? formatNaira(sellingKobo) : "₦0"}
                </p>
                <p className="truncate text-xs text-ink-400">
                  {form.sku.trim() || "no code yet"}
                </p>
              </div>
            </div>

            <div className="mt-4 border-t border-ink-100 pt-3">
              {form.barcode.trim() ? (
                <div className="flex flex-col items-center">
                  <Barcode
                    value={form.barcode.trim()}
                    moduleWidth={1.6}
                    height={44}
                    fontSize={10}
                  />
                  <p className="mt-1 text-xs text-ink-400">
                    Check the bars print sharp before you rely on it.
                  </p>
                </div>
              ) : (
                <p className="text-sm text-ink-500">
                  Type or scan a barcode and it will show up here.
                </p>
              )}
            </div>
          </section>
        </aside>
      </div>

      {/* ── Action bar ──────────────────────────────────────────────────── */}
      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-hairline bg-surface/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl items-center justify-end gap-2 px-4 py-3">
          {problem && (
            <span className="mr-auto hidden text-sm text-bad-700 sm:block">
              {problem}
            </span>
          )}
          <a
            href="/products"
            className="btn btn-ghost"
            onClick={(e) => {
              // Same page of the list you came from, not page 1.
              e.preventDefault();
              if (editing && productId) rememberEditedProduct(productId);
              router.push(editing ? productListUrl() : "/products");
            }}
          >
            Cancel
          </a>
          {!editing && (
            <button
              type="button"
              className="btn btn-outline"
              disabled={saving}
              onClick={() => void save(true)}
            >
              Save &amp; add another
            </button>
          )}
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? "Saving…" : editing ? "Save changes" : "Save product"}
          </button>
        </div>
      </div>
    </form>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Pieces
// ─────────────────────────────────────────────────────────────────────────────

function Field({
  label,
  htmlFor,
  error,
  hint,
  children,
}: {
  label: string;
  htmlFor: string;
  error?: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {error ? (
        <p className="error-text">{error}</p>
      ) : hint ? (
        <p className="hint">{hint}</p>
      ) : null}
    </div>
  );
}

/** A price field that keeps what was typed and reformats it on the way out. */
function MoneyInput({
  id,
  value,
  onChange,
  placeholder,
  invalid,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  invalid?: boolean;
}) {
  return (
    <div className="flex items-center rounded-lg border border-ink-200 bg-surface focus-within:border-brand-700 focus-within:ring-3 focus-within:ring-brand-100">
      <span className="pl-3 text-sm text-ink-400">₦</span>
      <input
        id={id}
        className="w-full rounded-lg border-0 bg-transparent px-2 py-2.5 text-[0.9375rem] text-ink-900 outline-none"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => {
          const parsed = parseMoneyInput(value);
          if (!Number.isNaN(parsed) && parsed > 0) onChange(String(parsed));
        }}
        placeholder={placeholder}
        inputMode="decimal"
        autoComplete="off"
        aria-invalid={invalid || undefined}
      />
    </div>
  );
}

/**
 * A select that can grow a new option in place.
 *
 * Choosing "＋ New category" swaps the select for a one-line input; the POST
 * goes to the find-or-create route, which hands back the existing row if the
 * name is already there — so re-typing "Drinks" quietly selects Drinks rather
 * than failing. The new option is appended locally so the select can show it
 * without a page reload.
 */
function QuickSelect<T extends { id: string; name: string }>({
  id,
  value,
  onChange,
  options,
  placeholder,
  allowCreate,
  createLabel,
  newPrompt,
  endpoint,
  extract,
  onCreated,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  options: T[];
  placeholder: string;
  allowCreate?: boolean;
  createLabel?: string;
  newPrompt?: string;
  endpoint?: string;
  extract?: (body: unknown) => T;
  onCreated?: (item: T) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    const name = draft.trim();
    if (!endpoint || !extract || name.length < 2) {
      setError("Use at least two letters.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError((body as { error?: string } | null)?.error ?? "Couldn't add that.");
        setBusy(false);
        return;
      }
      const item = extract(body);
      onCreated?.(item);
      onChange(item.id);
      setAdding(false);
      setDraft("");
      setBusy(false);
    } catch {
      setError("Couldn't reach the server.");
      setBusy(false);
    }
  }

  if (adding) {
    return (
      <div>
        <div className="flex gap-2">
          <input
            className="input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={newPrompt}
            autoFocus
            autoComplete="off"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void create();
              }
              if (e.key === "Escape") {
                setAdding(false);
                setError(null);
              }
            }}
          />
          <button
            type="button"
            className="btn btn-primary shrink-0"
            disabled={busy}
            onClick={() => void create()}
          >
            {busy ? "…" : "Add"}
          </button>
          <button
            type="button"
            className="btn btn-ghost shrink-0"
            onClick={() => {
              setAdding(false);
              setError(null);
            }}
          >
            Cancel
          </button>
        </div>
        {error && <p className="error-text">{error}</p>}
      </div>
    );
  }

  return (
    <div className="flex gap-2">
      <select
        id={id}
        className="select"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">{placeholder}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
      {allowCreate && (
        <button
          type="button"
          className="btn btn-outline shrink-0"
          onClick={() => setAdding(true)}
          title={createLabel}
        >
          + New
        </button>
      )}
    </div>
  );
}

/**
 * A square thumbnail picker.
 *
 * There is no object storage wired up yet, so this keeps the *smallest useful*
 * image — a 64px square, JPEG, stepped down in quality until it fits a few
 * kilobytes — and stores that inline. It is a shelf cue for the product list,
 * not a product photo, and it is deliberately capped so a shop with 4,000 lines
 * doesn't carry 4,000 full-size images in the database.
 */
function ThumbPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  async function handle(file: File) {
    setBusy(true);
    try {
      onChange(await compress(file));
    } catch {
      onChange("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shrink-0">
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handle(file);
          e.target.value = "";
        }}
      />
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        className="grid size-16 place-items-center overflow-hidden rounded-lg border border-dashed border-ink-300 bg-ink-50 text-ink-400 hover:border-brand-400 hover:text-brand-700"
        title={value ? "Change picture" : "Add a picture"}
      >
        {busy ? (
          <span className="text-xs">…</span>
        ) : value ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={value} alt="" className="size-full object-cover" />
        ) : (
          <span className="text-xs font-semibold">+ Photo</span>
        )}
      </button>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function kobo(raw: string): number {
  const parsed = parseMoneyInput(raw);
  return Number.isNaN(parsed) ? 0 : Math.round(parsed * 100);
}

function unitLabel(value: string): string {
  return PRODUCT_UNITS.find((u) => u.value === value)?.label.toLowerCase() ?? value;
}

function zodFields(error: {
  issues: { path: PropertyKey[]; message: string }[];
}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key =
      issue.path[0] === "extraUnits" && issue.path[1] !== undefined
        ? `extraUnits.${String(issue.path[1])}`
        : String(issue.path[0] ?? "form");
    if (!out[key]) out[key] = issue.message;
  }
  return out;
}

/** Cover-fit to 64px, then step JPEG quality down until it fits the column. */
async function compress(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";

  const scale = Math.max(size / bitmap.width, size / bitmap.height);
  const w = bitmap.width * scale;
  const h = bitmap.height * scale;
  ctx.drawImage(bitmap, (size - w) / 2, (size - h) / 2, w, h);
  bitmap.close?.();

  let quality = 0.7;
  let out = canvas.toDataURL("image/jpeg", quality);
  // `imageThumb` is capped at 4000 characters by the schema; 3800 leaves room
  // for the data-URL prefix and the JSON around it.
  while (out.length > 3800 && quality > 0.25) {
    quality -= 0.1;
    out = canvas.toDataURL("image/jpeg", quality);
  }
  return out;
}


/**
 * One way of selling in bulk: how many units it holds and what the whole
 * thing costs, with the per-unit price worked out underneath so the shop can
 * check it at a glance ("12 for ₦5,400 = ₦450 each, saves ₦50 each").
 */
function BulkRow({
  tone,
  title,
  qtyId,
  priceId,
  qty,
  price,
  unit,
  unitPrice,
  qtyLabel,
  priceLabel,
  qtyError,
  priceError,
  onQty,
  onPrice,
}: {
  tone: "brand" | "good" | "navy" | "ink";
  title: string;
  qtyId: string;
  priceId: string;
  qty: string;
  price: string;
  unit: string;
  unitPrice: string;
  qtyLabel: string;
  priceLabel: string;
  qtyError?: string;
  priceError?: string;
  onQty: (v: string) => void;
  onPrice: (v: string) => void;
}) {
  const n = Number(qty);
  const total = Number(String(price).replace(/[^0-9.]/g, ""));
  const single = Number(String(unitPrice).replace(/[^0-9.]/g, ""));
  const each = n >= 1 && total > 0 ? total / n : null;
  const fmt = (v: number) => `₦${v.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
  return (
    <div className="mt-3 border-t border-hairline pt-3">
      <p
        className={`mb-2 text-xs font-bold uppercase tracking-wide ${
          tone === "brand" ? "text-brand-800" : tone === "good" ? "text-good-700" : tone === "navy" ? "text-navy-700" : "text-ink-800"
        }`}
      >
        {title}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={qtyLabel} htmlFor={qtyId} error={qtyError}>
          <div className="flex items-center gap-2">
            <input
              id={qtyId}
              className="input"
              value={qty}
              onChange={(e) => onQty(e.target.value.replace(/[^0-9]/g, ""))}
              inputMode="numeric"
              placeholder="e.g. 6"
              aria-invalid={Boolean(qtyError)}
            />
            <span className="shrink-0 text-sm text-ink-500">{unit}</span>
          </div>
        </Field>
        <Field label={priceLabel} htmlFor={priceId} error={priceError}>
          <MoneyInput id={priceId} value={price} onChange={onPrice} placeholder="0" invalid={Boolean(priceError)} />
        </Field>
      </div>
      {each !== null ? (
        <p className="mt-1.5 text-xs text-ink-600">
          {n} {unit} for {fmt(total)} = <strong className="text-ink-900">{fmt(each)} each</strong>
          {single > each ? <span className="text-good-700"> · saves {fmt(single - each)} each</span> : null}
          {". "}Selling 10 takes {n * 10} {unit} from stock.
        </p>
      ) : null}
    </div>
  );
}

// ── Bigger units: pack, carton, bag, crate... named by the shop ─────────────

interface OwnUnitDraft {
  id: string;
  name: string;
  qty: string;
  price: string;
}

type BuiltIn = "PACK" | "ROLL" | "CARTON";
const BUILT_IN: Record<BuiltIn, { name: string; qty: "packQty" | "rollQty" | "cartonQty"; price: "packPrice" | "rollPrice" | "cartonPrice" }> = {
  PACK: { name: "Pack", qty: "packQty", price: "packPrice" },
  ROLL: { name: "Roll", qty: "rollQty", price: "rollPrice" },
  CARTON: { name: "Carton", qty: "cartonQty", price: "cartonPrice" },
};

/** Ready names to tap. Anything else can be typed. */
const UNIT_SUGGESTIONS = ["Bag", "Carton", "Crate", "Pack", "Dozen", "Bundle", "Tray", "Roll", "Sachet", "Box", "Bottle case", "Half carton"];

/** Colours the rows take in turn, so each unit stands apart. */
const ROW_TONES = [
  { text: "text-good-700", dot: "bg-good-700", ring: "ring-good-200" },
  { text: "text-navy-700", dot: "bg-navy-600", ring: "ring-navy-200" },
  { text: "text-warn-700", dot: "bg-warn-500", ring: "ring-warn-200" },
  { text: "text-sell-700", dot: "bg-sell-600", ring: "ring-sell-100" },
  { text: "text-ink-800", dot: "bg-ink-700", ring: "ring-ink-200" },
];

function newUnitId(): string {
  return Math.random().toString(36).slice(2, 10);
}

/**
 * One list for every bigger way of selling this product. The shop picks or
 * types the name (Bag, Crate, Carton...), how many pieces are in one and the
 * price of one. Pack, roll and carton keep their own fields underneath, so
 * products set up before this still work; any other name is saved as the
 * shop's own unit.
 */
function UnitsEditor({
  form,
  errors,
  unit,
  onChange,
}: {
  form: FormState;
  errors: Record<string, string>;
  unit: string;
  onChange: (patch: Partial<FormState>) => void;
}) {
  const builtInsInUse = (Object.keys(BUILT_IN) as BuiltIn[]).filter(
    (k) => form[BUILT_IN[k].qty].trim() !== "" || form[BUILT_IN[k].price].trim() !== "",
  );
  // A pack, roll or carton row stays on screen once added, even while empty.
  const [shown, setShown] = useState<BuiltIn[]>(builtInsInUse);
  const visibleBuiltIns = (Object.keys(BUILT_IN) as BuiltIn[]).filter(
    (k) => shown.includes(k) || builtInsInUse.includes(k),
  );
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState("");
  const focusId = useRef<string | null>(null);

  const usedNames = new Set([
    ...visibleBuiltIns.map((k) => BUILT_IN[k].name.toLowerCase()),
    ...form.ownUnits.map((u) => u.name.trim().toLowerCase()),
  ]);
  const total = visibleBuiltIns.length + form.ownUnits.length;
  const full = form.ownUnits.length >= 8;

  function add(rawName: string) {
    const name = rawName.trim().replace(/\s+/g, " ").slice(0, 30);
    if (!name || usedNames.has(name.toLowerCase())) return;
    const builtIn = (Object.keys(BUILT_IN) as BuiltIn[]).find((k) => BUILT_IN[k].name.toLowerCase() === name.toLowerCase());
    if (builtIn) {
      setShown((prev) => [...prev, builtIn]);
      focusId.current = `pf-${builtIn.toLowerCase()}-qty`;
    } else {
      if (full) return;
      const id = newUnitId();
      onChange({ ownUnits: [...form.ownUnits, { id, name, qty: "", price: "" }] });
      focusId.current = `pf-own-${id}-qty`;
    }
    setTyping(false);
    setTyped("");
  }

  // Put the cursor in the new row's "how many" box.
  useEffect(() => {
    if (!focusId.current) return;
    const el = document.getElementById(focusId.current) as HTMLInputElement | null;
    if (el) {
      el.focus();
      focusId.current = null;
    }
  });

  function removeBuiltIn(k: BuiltIn) {
    setShown((prev) => prev.filter((x) => x !== k));
    onChange({ [BUILT_IN[k].qty]: "", [BUILT_IN[k].price]: "" } as Partial<FormState>);
  }

  function setOwn(id: string, patch: Partial<OwnUnitDraft>) {
    onChange({ ownUnits: form.ownUnits.map((u) => (u.id === id ? { ...u, ...patch } : u)) });
  }

  let toneIndex = 0;
  const nextTone = () => ROW_TONES[toneIndex++ % ROW_TONES.length];

  return (
    <div className="mt-3 border-t border-hairline pt-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-xs font-bold uppercase tracking-wide text-ink-800">Bigger units</p>
        <p className="text-xs text-ink-500">Bag, carton, crate, or any name you use</p>
      </div>

      {total > 0 ? (
        <div className="mt-2 space-y-2">
          {visibleBuiltIns.map((k) => {
            const b = BUILT_IN[k];
            return (
              <UnitRow
                key={k}
                tone={nextTone()}
                idBase={`pf-${k.toLowerCase()}`}
                name={b.name}
                nameLocked
                qty={form[b.qty]}
                price={form[b.price]}
                unit={unit}
                unitPrice={form.sellingPrice}
                error={errors[b.qty] || errors[b.price]}
                onQty={(v) => onChange({ [b.qty]: v } as Partial<FormState>)}
                onPrice={(v) => onChange({ [b.price]: v } as Partial<FormState>)}
                onRemove={() => removeBuiltIn(k)}
              />
            );
          })}
          {form.ownUnits.map((u, i) => (
            <UnitRow
              key={u.id}
              tone={nextTone()}
              idBase={`pf-own-${u.id}`}
              name={u.name}
              qty={u.qty}
              price={u.price}
              unit={unit}
              unitPrice={form.sellingPrice}
              error={errors[`extraUnits.${i}`]}
              onName={(v) => setOwn(u.id, { name: v })}
              onQty={(v) => setOwn(u.id, { qty: v })}
              onPrice={(v) => setOwn(u.id, { price: v })}
              onRemove={() => onChange({ ownUnits: form.ownUnits.filter((x) => x.id !== u.id) })}
            />
          ))}
        </div>
      ) : null}

      {/* Add one: tap a ready name, or type your own. */}
      <div className="mt-3 rounded-xl border border-dashed border-ink-200 bg-white p-3">
        <p className="mb-2 text-xs font-semibold text-ink-600">
          {total === 0 ? "Do you also sell this by the bag, carton or crate? Add it:" : "Add another:"}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {UNIT_SUGGESTIONS.filter((n) => !usedNames.has(n.toLowerCase())).map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => add(n)}
              disabled={full && !BUILT_IN[n.toUpperCase() as BuiltIn]}
              className="inline-flex items-center gap-1 rounded-full bg-canvas px-3 py-1.5 text-xs font-semibold text-ink-700 ring-1 ring-hairline transition hover:bg-brand-50 hover:text-brand-800 hover:ring-brand-200 disabled:opacity-40"
            >
              <Plus className="size-3.5" aria-hidden />
              {n}
            </button>
          ))}
          {typing ? (
            <span className="inline-flex items-center gap-1">
              <input
                autoFocus
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    add(typed);
                  } else if (e.key === "Escape") {
                    setTyping(false);
                    setTyped("");
                  }
                }}
                placeholder="e.g. Big bag"
                maxLength={30}
                className="input h-8 w-36 text-xs"
                aria-label="Name of your selling unit"
              />
              <button type="button" onClick={() => add(typed)} className="btn btn-primary btn-sm h-8">
                Add
              </button>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setTyping(true)}
              disabled={full}
              className="inline-flex items-center gap-1 rounded-full bg-navy-50 px-3 py-1.5 text-xs font-bold text-navy-700 ring-1 ring-navy-200 transition hover:bg-navy-100 disabled:opacity-40"
            >
              <Pencil className="size-3.5" aria-hidden />
              Type your own name
            </button>
          )}
        </div>
        {typed && usedNames.has(typed.trim().toLowerCase()) ? (
          <p className="mt-1.5 text-xs text-bad-700">You already have a &ldquo;{typed.trim()}&rdquo;.</p>
        ) : null}
      </div>
    </div>
  );
}

function UnitRow({
  tone,
  idBase,
  name,
  nameLocked,
  qty,
  price,
  unit,
  unitPrice,
  error,
  onName,
  onQty,
  onPrice,
  onRemove,
}: {
  tone: { text: string; dot: string; ring: string };
  idBase: string;
  name: string;
  nameLocked?: boolean;
  qty: string;
  price: string;
  unit: string;
  unitPrice: string;
  error?: string;
  onName?: (v: string) => void;
  onQty: (v: string) => void;
  onPrice: (v: string) => void;
  onRemove: () => void;
}) {
  const n = Number(qty);
  const total = Number(String(price).replace(/[^0-9.]/g, ""));
  const single = Number(String(unitPrice).replace(/[^0-9.]/g, ""));
  const each = n >= 1 && total > 0 ? total / n : null;
  const fmt = (v: number) => `₦${v.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
  const label = name.trim() || "this unit";
  return (
    <div className={`rounded-xl bg-white p-3 ring-1 ${error ? "ring-bad-500" : tone.ring}`}>
      <div className="flex items-center gap-2">
        <span className={`size-2.5 shrink-0 rounded-full ${tone.dot}`} aria-hidden />
        {nameLocked ? (
          <p className={`text-sm font-extrabold ${tone.text}`}>{name}</p>
        ) : (
          <input
            value={name}
            onChange={(e) => onName?.(e.target.value.slice(0, 30))}
            className={`min-w-0 flex-1 rounded-md bg-transparent px-1 py-0.5 text-sm font-extrabold outline-none ring-1 ring-transparent hover:ring-hairline focus:ring-navy-300 ${tone.text}`}
            aria-label="Unit name"
            maxLength={30}
          />
        )}
        <button
          type="button"
          onClick={onRemove}
          className="ml-auto rounded-full p-1 text-ink-400 transition hover:bg-bad-50 hover:text-bad-700"
          aria-label={`Remove ${label}`}
          title={`Stop selling by the ${label.toLowerCase()}`}
        >
          <X className="size-4" />
        </button>
      </div>
      <div className="mt-2 grid gap-2.5 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-ink-600">How many in one {label.toLowerCase()}</span>
          <span className="flex items-center gap-2">
            <input
              id={`${idBase}-qty`}
              className="input"
              value={qty}
              onChange={(e) => onQty(e.target.value.replace(/[^0-9]/g, ""))}
              inputMode="numeric"
              placeholder="e.g. 20"
            />
            <span className="shrink-0 text-sm text-ink-500">{unit}</span>
          </span>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-ink-600">Price of one {label.toLowerCase()}</span>
          <MoneyInput id={`${idBase}-price`} value={price} onChange={onPrice} placeholder="0" invalid={Boolean(error)} />
        </label>
      </div>
      {error ? (
        <p className="mt-1.5 text-xs font-medium text-bad-700">{error}</p>
      ) : each !== null ? (
        <p className="mt-1.5 text-xs text-ink-600">
          {n} for {fmt(total)} = <strong className="text-ink-900">{fmt(each)} each</strong>
          {single > each ? <span className="text-good-700"> · saves {fmt(single - each)} each</span> : null}
        </p>
      ) : null}
    </div>
  );
}
