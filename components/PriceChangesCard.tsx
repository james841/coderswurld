import Link from "next/link";
import { ArrowDownRight, ArrowUpRight, Tag } from "lucide-react";

import { prisma } from "@/lib/db";
import { formatNaira } from "@/lib/money";
import { NEW_PRICE_MS, PRICE_KIND_LABEL } from "@/lib/priceChanges";

/** The last 7 days of price changes, newest first. */
async function recentPriceChanges(organizationId: string, showCost: boolean) {
  const since = new Date(Date.now() - NEW_PRICE_MS);
  return prisma.priceChange.findMany({
    where: {
      organizationId,
      createdAt: { gte: since },
      ...(showCost ? {} : { kind: { not: "COST" } }),
    },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
}

/**
 * "Prices changed in the last 7 days": every selling price (and, for people
 * allowed to see costs, every cost price) that went up or down this week, so
 * nobody sells at last week's price or forgets to change a shelf label.
 * Disappears by itself when nothing changed in 7 days.
 */
export async function PriceChangesCard({
  organizationId,
  timeZone,
  showCost,
}: {
  organizationId: string;
  timeZone: string;
  showCost: boolean;
}) {
  const rows = await recentPriceChanges(organizationId, showCost);
  if (rows.length === 0) return null;

  const products = new Set(rows.map((r) => r.productId)).size;
  const when = new Intl.DateTimeFormat("en-NG", { timeZone, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const SHOWN = 6;

  const row = (r: (typeof rows)[number]) => {
    const up = r.newKobo > r.oldKobo;
    return (
      <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
        <Link href={`/products/${r.productId}/edit`} className="min-w-0 flex-1 font-semibold text-ink-900 hover:underline">
          {r.productName}
        </Link>
        <span className="text-xs text-ink-500">{PRICE_KIND_LABEL[r.kind] ?? r.kind}</span>
        <span className="tabular text-ink-500 line-through">{r.oldKobo > 0 ? formatNaira(r.oldKobo) : "none"}</span>
        <span className={`inline-flex items-center gap-0.5 tabular font-bold ${up ? "text-bad-700" : "text-good-700"}`}>
          {up ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}
          {formatNaira(r.newKobo)}
        </span>
        <span className="w-full text-xs text-ink-400 sm:w-auto">
          {when.format(r.createdAt)}
          {r.userName ? ` · ${r.userName}` : ""}
          {r.source === "PURCHASE" ? " · from goods received" : r.source === "IMPORT" ? " · from Excel" : ""}
        </span>
      </li>
    );
  };

  return (
    <section className="card mb-4 overflow-hidden border-sell-100">
      <div className="flex flex-wrap items-center gap-2 border-b border-hairline bg-sell-50 px-4 py-3">
        <Tag className="size-4 text-sell-700" />
        <h2 className="text-base font-bold text-ink-950">Prices changed in the last 7 days</h2>
        <span className="text-sm text-ink-600">
          · {products} {products === 1 ? "product" : "products"}. Check the shelf labels.
        </span>
      </div>
      <ul className="divide-y divide-hairline">{rows.slice(0, SHOWN).map(row)}</ul>
      {rows.length > SHOWN ? (
        <details className="border-t border-hairline">
          <summary className="cursor-pointer px-4 py-2.5 text-sm font-semibold text-navy-700 hover:bg-ink-50">
            Show all {rows.length} changes
          </summary>
          <ul className="divide-y divide-hairline">{rows.slice(SHOWN).map(row)}</ul>
        </details>
      ) : null}
    </section>
  );
}
