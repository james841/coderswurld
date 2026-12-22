"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDownRight, ArrowUpRight, Check, Tag } from "lucide-react";

import { formatNaira } from "@/lib/money";

export interface PendingProduct {
  productId: string;
  productName: string;
  /** "Today, 2:15 pm", already in the shop's time zone. */
  when: string;
  by: string | null;
  source: string | null;
  changes: { kind: string; label: string; oldKobo: number; newKobo: number }[];
}

const SHOWN = 5;

/**
 * The dashboard's waiting price changes, with a Done button on each product
 * and one for all of them. Done means "the shelf label shows the new price":
 * the row leaves the dashboard for everyone, and the price history keeps who
 * ticked it off and when.
 */
export function PriceChangesList({ products }: { products: PendingProduct[] }) {
  const router = useRouter();
  const [done, setDone] = useState<Set<string>>(() => new Set());
  const [leaving, setLeaving] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [askAll, setAskAll] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const left = products.filter((p) => !done.has(p.productId));
  if (left.length === 0) return null;
  const shown = showAll ? left : left.slice(0, SHOWN);
  const hidden = left.length - shown.length;
  const changeCount = left.reduce((n, p) => n + p.changes.length, 0);

  async function confirm(body: { productIds: string[] } | { all: true }, key: string) {
    setBusy(key);
    setError(null);
    try {
      const res = await fetch("/api/price-changes/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(data?.error ?? "Couldn't save that. Check your connection and try again.");
      }
      const ids = "all" in body ? left.map((p) => p.productId) : body.productIds;
      // Fade the rows out first, then take them away.
      setLeaving((s) => new Set([...s, ...ids]));
      window.setTimeout(() => {
        setDone((s) => new Set([...s, ...ids]));
        if ("all" in body) router.refresh();
      }, 260);
      setAskAll(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save that.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card mb-5 overflow-hidden" aria-labelledby="price-changes-title">
      <div className="flex flex-wrap items-start gap-3 px-4 pt-4 pb-3 sm:px-5">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-navy-50 text-navy-700">
          <Tag className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="price-changes-title" className="text-base font-bold text-ink-950">
            New prices to put on the shelf
          </h2>
          <p className="mt-0.5 text-sm text-ink-600">
            {left.length === 1
              ? `1 product changed price${changeCount > 1 ? ` (${changeCount} prices)` : ""}.`
              : `${left.length} products changed price.`}{" "}
            Change the shelf labels, then tick each one done.
          </p>
        </div>
        {left.length > 1 ? (
          askAll ? (
            <div className="flex w-full items-center gap-2 sm:w-auto">
              <button
                type="button"
                className="btn btn-navy btn-sm"
                disabled={busy !== null}
                onClick={() => confirm({ all: true }, "all")}
              >
                <Check className="size-4" />
                {busy === "all" ? "Saving..." : `Yes, all ${left.length} done`}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAskAll(false)}>
                Cancel
              </button>
            </div>
          ) : (
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setAskAll(true)}>
              <Check className="size-4" />
              Mark all done
            </button>
          )
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="mx-4 mb-3 rounded-lg bg-bad-50 px-3 py-2 text-sm font-medium text-bad-700 sm:mx-5">
          {error}
        </p>
      ) : null}

      <ul className="px-2 pb-2 sm:px-3">
        {shown.map((p) => {
          const isLeaving = leaving.has(p.productId);
          return (
            <li
              key={p.productId}
              className={`grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 rounded-xl px-2 py-3 transition-[opacity,transform] duration-200 ease-out hover:bg-ink-50 sm:px-3 ${
                isLeaving ? "translate-x-2 opacity-0" : ""
              }`}
            >
              <div className="min-w-0">
                <Link
                  href={`/products/${p.productId}/edit`}
                  className="block truncate font-semibold text-ink-950 hover:underline"
                >
                  {p.productName}
                </Link>
                <ul className="mt-1.5 flex flex-col gap-1">
                  {p.changes.map((c) => {
                    const up = c.newKobo > c.oldKobo;
                    const pct = c.oldKobo > 0 ? Math.round(((c.newKobo - c.oldKobo) / c.oldKobo) * 100) : null;
                    return (
                      <li key={c.kind} className="flex flex-wrap items-baseline gap-x-2 text-sm">
                        <span className="w-28 shrink-0 text-ink-600">{c.label}</span>
                        <span className="tabular text-ink-500 line-through decoration-ink-300">
                          {c.oldKobo > 0 ? formatNaira(c.oldKobo) : "none"}
                        </span>
                        <span className="tabular font-bold text-ink-950">{formatNaira(c.newKobo)}</span>
                        <span
                          className={`inline-flex items-center gap-0.5 text-xs font-semibold tabular ${
                            up ? "text-bad-700" : "text-good-700"
                          }`}
                        >
                          {up ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}
                          {pct !== null ? `${up ? "+" : ""}${pct}%` : up ? "new" : ""}
                        </span>
                      </li>
                    );
                  })}
                </ul>
                <p className="mt-1.5 text-xs text-ink-500">
                  {p.when}
                  {p.by ? ` by ${p.by}` : ""}
                  {p.source ? `, from ${p.source}` : ""}
                </p>
              </div>
              <button
                type="button"
                className="btn btn-outline btn-sm min-h-11 self-center hover:border-good-200 hover:bg-good-50 hover:text-good-700"
                disabled={busy !== null || isLeaving}
                onClick={() => confirm({ productIds: [p.productId] }, p.productId)}
                aria-label={`Mark ${p.productName} done: the new price is on the shelf`}
              >
                <Check className="size-4" />
                {busy === p.productId ? "Saving..." : "Done"}
              </button>
            </li>
          );
        })}
      </ul>

      {hidden > 0 ? (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="w-full px-5 py-3 text-left text-sm font-semibold text-navy-700 hover:bg-ink-50"
        >
          Show {hidden} more {hidden === 1 ? "product" : "products"}
        </button>
      ) : null}
    </section>
  );
}
