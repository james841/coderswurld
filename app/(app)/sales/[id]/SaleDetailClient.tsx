"use client";

import { useEffect, useMemo, useState } from "react";
import { printReceipt } from "@/lib/printReceipt";
import { ReceiptSheet } from "@/components/receipt/ReceiptSheet";
import { type ReceiptDesign, type ReceiptWidth } from "@/lib/receiptDesign";
import { useRouter } from "next/navigation";
import { Printer, RotateCcw, Undo2 } from "lucide-react";

import { formatNaira } from "@/lib/money";
import { RETURN_REASONS } from "@/lib/returnReasons";
import {
  PAYMENT_METHOD_LABELS,
  SALE_STATUS_LABELS,
  type PaymentMethod,
  type SaleStatus,
} from "@/lib/constants";

export interface SaleDetail {
  id: string;
  receiptNo: string;
  soldAt: string; // ISO
  status: string;
  priceMode: string;
  paymentMethod: string;
  subtotalKobo: number;
  discountKobo: number;
  taxKobo: number;
  totalKobo: number;
  tenderedKobo: number;
  changeKobo: number;
  paidKobo: number;
  balanceKobo: number;
  note: string | null;
  voidedReason: string | null;
  voidedAt?: string | null;
  voidedByName?: string | null;
  cashierName: string;
  customer: { id: string; name: string; phone: string | null } | null;
  branch: { name: string; code: string };
  items: {
    id: string;
    productName: string;
    sku: string | null;
    unit: string;
    quantity: number;
    unitPriceKobo: number;
    discountKobo: number;
    lineTotalKobo: number;
    priceType: string;
  }[];
}

type Org = { name: string; phone: string | null; address: string | null; logoUrl: string | null; timezone: string };
type Settings = {
  receiptWidth: ReceiptWidth;
  receiptHeader: string | null;
  receiptFooter: string;
  receiptShowLogo: boolean;
  receiptShowCashier: boolean;
};

const methodLabel = (m: string) => PAYMENT_METHOD_LABELS[m as PaymentMethod] ?? m;
const statusLabel = (s: string) => SALE_STATUS_LABELS[s as SaleStatus] ?? s;

export function SaleDetailClient({
  detail,
  org,
  settings,
  canVoid,
  canReprint = false,
  itemReturns,
  design,
}: {
  design: ReceiptDesign;
  detail: SaleDetail;
  org: Org;
  settings: Settings;
  canVoid: boolean;
  /** Admins and managers. A cashier's receipt is printed once, at the till. */
  canReprint?: boolean;
  /** Single-item returns card, built on the server page. */
  itemReturns?: React.ReactNode;
}) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const voided = detail.status !== "COMPLETED";

  // No printing for someone who can't reprint, not even the browser's Ctrl+P.
  useEffect(() => {
    if (canReprint) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canReprint]);

  const stamp = useMemo(
    () =>
      new Intl.DateTimeFormat("en-NG", {
        timeZone: org.timezone,
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(detail.soldAt)),
    [detail.soldAt, org.timezone],
  );

  async function doVoid() {
    if (voiding) return;
    if (reason.trim().length < 3) {
      setError("Pick or type a reason first.");
      return;
    }
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setVoiding(true);
    setError(null);
    try {
      const res = await fetch(`/api/sales/${detail.id}/void`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason: reason.trim() || undefined }),
      });
      if (res.ok) {
        router.refresh();
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? "Couldn't return this receipt. Please try again.");
      setVoiding(false);
      setConfirming(false);
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
      setVoiding(false);
      setConfirming(false);
    }
  }

  return (
    <div className="space-y-4">
      {voided && (
        <div className="flex items-start gap-3 rounded-2xl border border-bad-200 bg-bad-50 p-4">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-white text-bad-700 ring-1 ring-bad-200">
            <Undo2 className="size-5" />
          </span>
          <div className="min-w-0">
            <p className="font-bold text-bad-700">This receipt was returned</p>
            <p className="mt-0.5 text-sm text-ink-700">
              {detail.voidedByName ? <>By <strong>{detail.voidedByName}</strong></> : "Returned"}
              {detail.voidedAt
                ? ` on ${new Intl.DateTimeFormat("en-NG", { timeZone: org.timezone, dateStyle: "full", timeStyle: "short" }).format(new Date(detail.voidedAt))}`
                : ""}
              {detail.voidedReason ? <> · &ldquo;{detail.voidedReason}&rdquo;</> : null}
            </p>
            <p className="mt-0.5 text-sm text-ink-500">
              The goods went back into stock and it no longer counts in sales totals or the cashier&apos;s sales.
            </p>
          </div>
        </div>
      )}

      <div
        className={`grid gap-4 lg:items-start ${
          settings.receiptWidth === "A4" ? "" : "lg:grid-cols-[22rem_minmax(0,1fr)]"
        }`}
      >
        {/* The artifact: a faithful reprint of the slip */}
        <div>
          <div id="sale-receipt" className={`flex justify-center lg:block ${canReprint ? "" : "print:hidden"}`}>
            <div
              className={`${settings.receiptWidth === "A4" ? "w-full max-w-[186mm]" : "w-fit"} shadow-[0_6px_20px_rgba(10,20,40,0.12)]`}
            >
              <ReceiptSheet
                data={{
                  receiptNo: detail.receiptNo,
                  cashierName: detail.cashierName,
                  items: detail.items.map((it) => ({
                    name: it.productName,
                    unit: it.unit,
                    quantity: it.quantity,
                    unitPriceKobo: it.unitPriceKobo,
                    lineTotalKobo: it.lineTotalKobo,
                  })),
                  subtotalKobo: detail.subtotalKobo,
                  discountKobo: detail.discountKobo,
                  taxKobo: detail.taxKobo,
                  totalKobo: detail.totalKobo,
                  paidKobo: detail.paidKobo,
                  balanceKobo: detail.balanceKobo,
                  tenderedKobo: detail.tenderedKobo,
                  changeKobo: detail.changeKobo,
                  paymentMethod: detail.paymentMethod as PaymentMethod,
                  offline: false,
                }}
                org={org}
                branch={detail.branch}
                settings={settings}
                design={design}
                stamp={stamp}
                banner={voided ? statusLabel(detail.status).toUpperCase() : null}
                customerName={detail.customer?.name ?? null}
              />
              <div className="receipt-paper-edge" aria-hidden />
            </div>
          </div>

          {canReprint ? (
            <button
              type="button"
              onClick={() => void printReceipt(document.querySelector("#sale-receipt .receipt-sheet"))}
              className="btn btn-dark mt-3 w-full"
            >
              <Printer className="size-4" />
              Reprint receipt
            </button>
          ) : (
            <p className="mt-3 flex items-start gap-2 rounded-xl bg-canvas px-3 py-2.5 text-sm text-ink-600 ring-1 ring-hairline">
              <Printer className="mt-0.5 size-4 shrink-0" />
              Receipts are printed once, at the till. Ask a manager or admin if this one must be printed again.
            </p>
          )}
        </div>

        {/* The quieter column: the glance figure, the facts, the one dangerous action */}
        <div className="space-y-4">
          <div className="card card-pad">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm text-ink-500">Total</p>
                <p
                  className={`tabular mt-1 text-3xl font-bold tracking-tight ${
                    voided ? "text-ink-400 line-through" : "text-ink-950"
                  }`}
                >
                  {formatNaira(detail.totalKobo)}
                </p>
              </div>
              <StatusBadge status={detail.status} />
            </div>
            {detail.balanceKobo > 0 && !voided && (
              <p className="mt-2 text-sm font-medium text-warn-700">
                {formatNaira(detail.balanceKobo)} still owed
              </p>
            )}
            {detail.changeKobo > 0 && (
              <p className="mt-1 text-sm text-ink-500">
                Change given {formatNaira(detail.changeKobo)}
              </p>
            )}
          </div>

          <dl className="card card-pad divide-y divide-hairline">
            <DRow label="Receipt" value={detail.receiptNo} />
            <DRow label="Date" value={stamp} />
            <DRow label="Served by" value={detail.cashierName} />
            <DRow label="Branch" value={`${detail.branch.name} (${detail.branch.code})`} />
            <DRow label="Payment" value={methodLabel(detail.paymentMethod)} />
            <DRow
              label="Price"
              value={detail.priceMode === "WHOLESALE" ? "Wholesale" : "Retail"}
            />
            <DRow label="Customer" value={detail.customer?.name ?? "Walk-in"} />
            {detail.customer?.phone && <DRow label="Phone" value={detail.customer.phone} />}
            {detail.note && <DRow label="Note" value={detail.note} />}
          </dl>

          {itemReturns}

          {canVoid && (
            <div className="card overflow-hidden">
              <div className="flex items-start gap-3 border-b border-hairline bg-canvas px-4 py-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-bad-50 text-bad-700">
                  <RotateCcw className="size-4" />
                </span>
                <div>
                  <h2 className="text-sm font-bold text-ink-900">Return this receipt</h2>
                  <p className="text-sm leading-relaxed text-ink-500">
                    For a receipt printed by mistake or goods handed back. Every item goes back into stock and the
                    sale comes off the cashier&apos;s sales and today&apos;s totals.
                  </p>
                </div>
              </div>
              <div className="space-y-3 p-4">
                <div>
                  <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-ink-500">Why?</p>
                  <div className="flex flex-wrap gap-1.5">
                    {RETURN_REASONS.map((r) => (
                      <button
                        key={r}
                        type="button"
                        disabled={voiding}
                        onClick={() => {
                          setReason(r);
                          setError(null);
                        }}
                        className={`rounded-full px-3 py-1.5 text-xs font-semibold ring-1 transition ${
                          reason === r ? "bg-navy-800 text-white ring-navy-800" : "bg-white text-ink-700 ring-hairline hover:bg-canvas"
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                  <input
                    value={reason}
                    onChange={(e) => {
                      setReason(e.target.value);
                      setError(null);
                    }}
                    className="input mt-2"
                    placeholder="Or type the reason"
                    maxLength={300}
                    disabled={voiding}
                  />
                </div>

                {error && <p className="rounded-lg bg-bad-50 px-3 py-2 text-sm text-bad-700">{error}</p>}

                {confirming && !voiding ? (
                  <p className="rounded-lg bg-brand-50 px-3 py-2 text-sm font-medium text-brand-700">
                    Sure? {detail.items.length} line{detail.items.length === 1 ? "" : "s"} go back into stock. This
                    can&apos;t be undone.
                  </p>
                ) : null}

                <div className="flex items-center justify-end gap-2">
                  {confirming && !voiding && (
                    <button type="button" onClick={() => setConfirming(false)} className="btn btn-outline btn-sm">
                      Keep the sale
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={doVoid}
                    disabled={voiding}
                    className="btn btn-sm bg-bad-700 text-white hover:brightness-110 disabled:opacity-60"
                  >
                    <RotateCcw className="size-4" />
                    {voiding ? "Returning…" : confirming ? "Yes, return it" : "Return receipt"}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const cls =
    status === "COMPLETED"
      ? "badge-good"
      : status === "PARTIAL_REFUND"
        ? "badge-warn"
        : "badge-bad";
  return <span className={`badge ${cls} shrink-0`}>{statusLabel(status)}</span>;
}

function DRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
      <dt className="shrink-0 text-sm text-ink-500">{label}</dt>
      <dd className="min-w-0 break-words text-right text-sm font-medium text-ink-900">{value}</dd>
    </div>
  );
}


