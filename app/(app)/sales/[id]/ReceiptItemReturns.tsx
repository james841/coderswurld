"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, PackageOpen, RotateCcw, Undo2 } from "lucide-react";

import { formatNaira } from "@/lib/money";
import { ReturnItemDialog, type ReturnLine, type ReturnSale } from "@/components/ReturnItemDialog";

export interface ReturnRecord {
  id: string;
  label: string;
  productName: string;
  refundKobo: number;
  reason: string;
  userName: string;
  createdAt: string;
  kind: string;
}

function fmtQty(n: number): string {
  return n.toLocaleString("en-NG", { maximumFractionDigits: 3 });
}

/**
 * On a receipt's page: return one item (or part of it), and see what was
 * returned from this receipt before, by whom and why.
 */
export function ReceiptItemReturns({
  sale,
  lines,
  returns,
  canReturn,
  timezone,
}: {
  sale: ReturnSale;
  lines: ReturnLine[];
  returns: ReturnRecord[];
  canReturn: boolean;
  timezone: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState<ReturnLine | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const when = new Intl.DateTimeFormat("en-NG", { timeZone: timezone, dateStyle: "medium", timeStyle: "short" });
  const left = lines.filter((l) => l.quantity > 0);
  const refunded = returns.reduce((n, r) => n + r.refundKobo, 0);

  if (!canReturn && returns.length === 0) return null;

  return (
    <>
      {canReturn && left.length > 0 ? (
        <div className="card overflow-hidden">
          <div className="flex items-start gap-3 border-b border-hairline bg-canvas px-4 py-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-700">
              <PackageOpen className="size-4" />
            </span>
            <div>
              <h2 className="text-sm font-bold text-ink-900">Return single items</h2>
              <p className="text-sm text-ink-500">Only some items coming back? Return just those. The rest of the sale stays.</p>
            </div>
          </div>
          {done ? (
            <p className="flex items-center gap-2 border-b border-good-100 bg-good-50 px-4 py-2.5 text-sm font-semibold text-good-700" role="status">
              <CheckCircle2 className="size-4 shrink-0" /> {done}
            </p>
          ) : null}
          <ul className="divide-y divide-hairline">
            {left.map((l) => (
              <li key={l.id} className="flex items-center gap-3 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-ink-950">{l.productName}</p>
                  <p className="text-xs text-ink-500">
                    {fmtQty(l.quantity)} {l.unit} · {formatNaira(l.lineTotalKobo)}
                    {l.returnedQty > 0 ? ` · ${fmtQty(l.returnedQty)} returned` : ""}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setDone(null);
                    setOpen(l);
                  }}
                  className="btn btn-sm border border-brand-200 bg-brand-50 text-brand-800 hover:bg-brand-100"
                >
                  <RotateCcw className="size-4" /> Return
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {returns.length > 0 ? (
        <div className="card overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b border-hairline px-4 py-3">
            <h2 className="flex items-center gap-2 text-sm font-bold text-ink-900">
              <Undo2 className="size-4 text-brand-700" /> Returned from this receipt
            </h2>
            <span className="tabular text-sm font-extrabold text-good-700">{formatNaira(refunded)}</span>
          </div>
          <ul className="divide-y divide-hairline">
            {returns.map((r) => (
              <li key={r.id} className="px-4 py-2.5">
                <div className="flex items-start justify-between gap-3">
                  <p className="text-sm font-semibold text-ink-900">
                    {r.label} <span className="font-normal text-ink-500">of</span> {r.productName}
                  </p>
                  <span className="tabular shrink-0 text-sm font-bold text-ink-800">{formatNaira(r.refundKobo)}</span>
                </div>
                <p className="text-xs text-ink-500">
                  {when.format(new Date(r.createdAt))} · by {r.userName} · &ldquo;{r.reason}&rdquo;
                </p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {open ? (
        <ReturnItemDialog
          sale={sale}
          line={open}
          timezone={timezone}
          onClose={() => setOpen(null)}
          onDone={(r) => {
            setOpen(null);
            setDone(`${r.label} of ${open.productName} is back in stock. ${formatNaira(r.refundKobo)} came off this receipt.`);
            router.refresh();
          }}
        />
      ) : null}
    </>
  );
}
