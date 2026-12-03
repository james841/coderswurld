"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, PackageSearch, RotateCcw } from "lucide-react";

import { formatNaira } from "@/lib/money";
import { sellUnitName } from "@/lib/pos";
import {
  ReturnItemDialog,
  type ReturnLine,
  type ReturnSale,
} from "@/components/ReturnItemDialog";

export interface SoldLine {
  sale: ReturnSale;
  line: ReturnLine;
}

function fmtQty(n: number): string {
  return n.toLocaleString("en-NG", { maximumFractionDigits: 3 });
}

/** The sold items, each with a Return button that opens the return dialog. */
export function ReturnsClient({
  lines,
  timezone,
}: {
  lines: SoldLine[];
  timezone: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState<SoldLine | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const timeFmt = new Intl.DateTimeFormat("en-NG", {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
  });

  if (lines.length === 0) {
    return (
      <div className="card flex flex-col items-center gap-2 px-6 py-12 text-center">
        <PackageSearch className="size-9 text-ink-300" />
        <p className="font-semibold text-ink-900">No sold items found</p>
        <p className="max-w-sm text-sm text-ink-500">
          Try another spelling, another cashier or another day. Items from
          receipts already returned in full don&apos;t show.
        </p>
      </div>
    );
  }

  return (
    <>
      {done ? (
        <div
          className="mb-3 flex items-center gap-2 rounded-xl bg-good-50 px-4 py-3 text-sm font-semibold text-good-700 ring-1 ring-good-100"
          role="status"
        >
          <CheckCircle2 className="size-5 shrink-0" />
          {done}
        </div>
      ) : null}
      <ul className="card divide-y divide-hairline overflow-hidden">
        {lines.map((s) => {
          const { line, sale } = s;
          const bulk = line.sellUnit !== "UNIT" && line.sellSize > 1;
          const lots = bulk ? line.quantity / line.sellSize : 0;
          return (
            <li
              key={line.id}
              className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 px-4 py-3 transition hover:bg-canvas/60 sm:flex sm:gap-x-4"
            >
              <div className="w-14 shrink-0">
                <p className="tabular text-sm font-bold text-ink-900">
                  {timeFmt.format(new Date(sale.soldAt))}
                </p>
                <p className="truncate text-[11px] text-ink-500">
                  {sale.receiptNo.split("-").pop()}
                </p>
              </div>
              <div className="min-w-0 flex-1">
                <p className="font-semibold leading-snug text-ink-950 sm:truncate">
                  {line.productName}
                </p>
                <p className="truncate text-xs text-ink-500">
                  {bulk && Number.isInteger(Math.round(lots * 1000) / 1000)
                    ? `${fmtQty(lots)} ${sellUnitName(line.sellUnit, lots, line.sellName)} · `
                    : ""}
                  {fmtQty(line.quantity)} {line.unit} · {sale.cashierName} ·{" "}
                  {sale.receiptNo}
                </p>
                {line.returnedQty > 0 ? (
                  <p className="mt-0.5 inline-flex rounded bg-brand-50 px-1.5 py-0.5 text-[10.5px] font-bold uppercase text-brand-700">
                    {fmtQty(line.returnedQty)} {line.unit} returned already
                  </p>
                ) : null}
              </div>
              <div className="col-start-2 flex items-center justify-between gap-3 sm:contents">
                <p className="tabular shrink-0 text-base font-extrabold text-ink-950">
                  {formatNaira(line.lineTotalKobo)}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setDone(null);
                    setOpen(s);
                  }}
                  className="btn btn-sm shrink-0 border border-brand-200 bg-brand-50 text-brand-800 hover:bg-brand-100"
                >
                  <RotateCcw className="size-4" />
                  Return
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {open ? (
        <ReturnItemDialog
          sale={open.sale}
          line={open.line}
          timezone={timezone}
          onClose={() => setOpen(null)}
          onDone={(r) => {
            setOpen(null);
            setDone(
              `${r.label} of ${open.line.productName} is back in stock. ${formatNaira(r.refundKobo)} came off receipt ${open.sale.receiptNo}${
                r.wholeReceipt ? ", which is now fully returned" : ""
              }.`,
            );
            router.refresh();
          }}
        />
      ) : null}
    </>
  );
}
