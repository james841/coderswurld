"use client";

import { useMemo, useState } from "react";
import { Minus, PackageOpen, Plus, RotateCcw, X } from "lucide-react";

import { formatNaira } from "@/lib/money";
import { sellUnitName } from "@/lib/pos";
import { ITEM_RETURN_REASONS, itemRefund } from "@/lib/returnReasons";

/** What the dialog needs to know about the receipt. */
export interface ReturnSale {
  id: string;
  receiptNo: string;
  subtotalKobo: number;
  discountKobo: number;
  taxKobo: number;
  totalKobo: number;
  /** Sum of the line discounts on the receipt. */
  lineDiscountsKobo: number;
  balanceKobo: number;
  cashierName: string;
  soldAt: string;
}

/** The line being returned (quantity = units still on the receipt). */
export interface ReturnLine {
  id: string;
  productName: string;
  unit: string;
  quantity: number;
  returnedQty: number;
  lineTotalKobo: number;
  discountKobo: number;
  unitCostKobo: number;
  sellUnit: string;
  sellSize: number;
  sellName: string | null;
}

function fmtQty(n: number): string {
  return n.toLocaleString("en-NG", { maximumFractionDigits: 3 });
}

/**
 * Hand back some of one item: pick how many, why, see the money it gives
 * back, confirm. A line sold by the bag or carton counts in whole bags by
 * default; "single pieces" switches to counting pieces.
 */
export function ReturnItemDialog({
  sale,
  line,
  timezone,
  onClose,
  onDone,
}: {
  sale: ReturnSale;
  line: ReturnLine;
  timezone: string;
  onClose: () => void;
  onDone: (result: { refundKobo: number; label: string; wholeReceipt: boolean }) => void;
}) {
  const bulk = line.sellUnit !== "UNIT" && line.sellSize > 1;
  const wholeLots = bulk ? Math.floor(line.quantity / line.sellSize + 1e-9) : 0;
  const [byPiece, setByPiece] = useState(!bulk || wholeLots === 0);
  const step = byPiece ? 1 : line.sellSize;
  const maxSteps = byPiece ? Math.floor(line.quantity + 1e-9) : wholeLots;
  const [count, setCount] = useState(1);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const units = Math.min(maxSteps, Math.max(1, count)) * step;
  const preview = useMemo(
    () => itemRefund(sale, line, units),
    [sale, line, units],
  );
  const fromDebt = Math.min(sale.balanceKobo, preview.refundKobo);
  const handBack = preview.refundKobo - fromDebt;
  const lotName = sellUnitName(line.sellUnit, count, line.sellName);
  const ok = reason.trim().length >= 3 && maxSteps >= 1;

  async function submit() {
    if (!ok || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/sales/${sale.id}/return-item`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ itemId: line.id, units, reason: reason.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        refundKobo?: number;
        label?: string;
        wholeReceipt?: boolean;
      };
      if (!res.ok) {
        setError(body.error ?? "Couldn't return this item. Try again.");
        setBusy(false);
        return;
      }
      onDone({ refundKobo: body.refundKobo ?? preview.refundKobo, label: body.label ?? "", wholeReceipt: Boolean(body.wholeReceipt) });
    } catch {
      setError("Couldn't reach the server. Check the internet and try again.");
      setBusy(false);
    }
  }

  const soldAt = new Intl.DateTimeFormat("en-NG", { timeZone: timezone, dateStyle: "medium", timeStyle: "short" }).format(
    new Date(sale.soldAt),
  );

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink-950/55 p-0 backdrop-blur-[2px] sm:items-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-label={`Return ${line.productName}`}
        className="w-full max-w-md overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
        }}
      >
        <div className="texture-waves relative bg-navy-900 px-5 pb-5 pt-4 text-white">
          <button
            type="button"
            onClick={onClose}
            className="absolute right-3 top-3 rounded-full p-1.5 text-white/75 transition hover:bg-white/15 hover:text-white"
            aria-label="Close"
          >
            <X className="size-5" />
          </button>
          <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.12em] text-brand-300">
            <PackageOpen className="size-3.5" /> Return an item
          </p>
          <h2 className="mt-1 pr-8 text-xl font-extrabold leading-tight">{line.productName}</h2>
          <p className="mt-1 text-sm text-white/70">
            Receipt {sale.receiptNo} · {sale.cashierName} · {soldAt}
          </p>
          <p className="mt-2 inline-flex rounded-full bg-white/10 px-2.5 py-1 text-xs font-semibold text-white/90 ring-1 ring-white/15">
            {fmtQty(line.quantity)} {line.unit} still on the receipt
            {line.returnedQty > 0 ? ` · ${fmtQty(line.returnedQty)} returned before` : ""}
          </p>
        </div>

        <div className="space-y-4 p-5">
          {/* How many */}
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-xs font-bold uppercase tracking-wide text-ink-500">How many are coming back?</p>
              {bulk && wholeLots > 0 ? (
                <div className="inline-flex rounded-lg bg-canvas p-0.5 text-xs font-semibold ring-1 ring-hairline">
                  <button
                    type="button"
                    onClick={() => {
                      setByPiece(false);
                      setCount(1);
                    }}
                    className={`rounded-md px-2.5 py-1 ${!byPiece ? "bg-navy-700 text-white" : "text-ink-500"}`}
                  >
                    {sellUnitName(line.sellUnit, 2, line.sellName).replace(/^./, (c) => c.toUpperCase())}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setByPiece(true);
                      setCount(1);
                    }}
                    className={`rounded-md px-2.5 py-1 ${byPiece ? "bg-navy-700 text-white" : "text-ink-500"}`}
                  >
                    Single {line.unit}
                  </button>
                </div>
              ) : null}
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setCount((c) => Math.max(1, c - 1))}
                disabled={count <= 1}
                className="grid size-12 place-items-center rounded-2xl bg-canvas text-ink-800 ring-1 ring-hairline transition hover:bg-ink-100 disabled:opacity-40"
                aria-label="One less"
              >
                <Minus className="size-5" />
              </button>
              <div className="min-w-0 flex-1 text-center">
                <p className="tabular text-4xl font-black text-ink-950">{Math.min(count, maxSteps)}</p>
                <p className="text-sm font-semibold text-ink-500">
                  {byPiece ? line.unit : `${lotName} · ${fmtQty(units)} ${line.unit}`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCount((c) => Math.min(maxSteps, c + 1))}
                disabled={count >= maxSteps}
                className="grid size-12 place-items-center rounded-2xl bg-canvas text-ink-800 ring-1 ring-hairline transition hover:bg-ink-100 disabled:opacity-40"
                aria-label="One more"
              >
                <Plus className="size-5" />
              </button>
            </div>
            {maxSteps > 1 ? (
              <button
                type="button"
                onClick={() => setCount(maxSteps)}
                className="mx-auto mt-2 block text-xs font-semibold text-navy-700 hover:underline"
              >
                All {maxSteps} {byPiece ? line.unit : sellUnitName(line.sellUnit, maxSteps, line.sellName)}
              </button>
            ) : null}
          </div>

          {/* Why */}
          <div>
            <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-ink-500">Why?</p>
            <div className="flex flex-wrap gap-1.5">
              {ITEM_RETURN_REASONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setReason(r)}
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
              onChange={(e) => setReason(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submit();
              }}
              placeholder="Or type the reason"
              maxLength={300}
              className="input mt-2"
            />
          </div>

          {/* Money */}
          <div className="rounded-2xl bg-good-50 p-4 ring-1 ring-good-100">
            <div className="flex items-baseline justify-between gap-3">
              <p className="text-sm font-semibold text-good-700">
                {handBack > 0 ? "Give the customer back" : "Comes off what they owe"}
              </p>
              <p className="tabular text-2xl font-black text-good-700">{formatNaira(handBack > 0 ? handBack : fromDebt)}</p>
            </div>
            {handBack > 0 && fromDebt > 0 ? (
              <p className="mt-0.5 text-xs text-ink-600">
                Plus {formatNaira(fromDebt)} taken off what they still owe on this receipt.
              </p>
            ) : null}
            <p className="mt-1 text-xs text-ink-600">
              Receipt total goes from {formatNaira(sale.totalKobo)} to{" "}
              <strong className="text-ink-900">{formatNaira(Math.max(0, sale.totalKobo - preview.refundKobo))}</strong>. The{" "}
              {fmtQty(units)} {line.unit} go back into stock.
            </p>
          </div>

          {error ? <p className="rounded-lg bg-bad-50 px-3 py-2 text-sm font-medium text-bad-700">{error}</p> : null}

          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={onClose} className="btn btn-outline">
              Cancel
            </button>
            <button type="button" onClick={() => void submit()} disabled={!ok || busy} className="btn btn-primary disabled:opacity-50">
              <RotateCcw className="size-4" />
              {busy ? "Returning…" : "Return to stock"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
