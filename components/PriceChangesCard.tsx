import { prisma } from "@/lib/db";
import { isoDateInZone } from "@/lib/dates";
import { PENDING_PRICE_MS, PRICE_KINDS, priceKindLabel } from "@/lib/priceChanges";
import { PriceChangesList, type PendingProduct } from "@/components/PriceChangesList";

/** Price changes nobody has ticked off yet, newest first. */
async function pendingPriceChanges(organizationId: string, showCost: boolean) {
  const since = new Date(Date.now() - PENDING_PRICE_MS);
  return prisma.priceChange.findMany({
    where: {
      organizationId,
      confirmedAt: null,
      createdAt: { gte: since },
      ...(showCost ? {} : { kind: { not: "COST" } }),
    },
    orderBy: { createdAt: "desc" },
    take: 400,
  });
}

/**
 * "New prices to put on the shelf": every product whose selling price (and,
 * for people allowed to see costs, cost price) moved and that nobody has
 * ticked off yet. One row per product, with a Done button, so the card
 * empties as the shelf labels get changed. Anything left alone leaves by
 * itself after 30 days. Disappears when there's nothing waiting.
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
  const rows = await pendingPriceChanges(organizationId, showCost);
  if (rows.length === 0) return null;

  const now = new Date();
  const todayKey = isoDateInZone(now, timeZone);
  const yesterdayKey = isoDateInZone(new Date(now.getTime() - 86_400_000), timeZone);
  const time = new Intl.DateTimeFormat("en-NG", { timeZone, hour: "numeric", minute: "2-digit", hour12: true });
  const day = new Intl.DateTimeFormat("en-NG", { timeZone, day: "numeric", month: "short" });
  const when = (d: Date) => {
    const key = isoDateInZone(d, timeZone);
    const prefix = key === todayKey ? "Today" : key === yesterdayKey ? "Yesterday" : day.format(d);
    return `${prefix}, ${time.format(d)}`;
  };

  // Group by product, newest product first. When one price moved twice this
  // week, show where it started and where it ended up.
  const byProduct = new Map<string, PendingProduct>();
  for (const r of rows) {
    let p = byProduct.get(r.productId);
    if (!p) {
      p = {
        productId: r.productId,
        productName: r.productName,
        when: when(r.createdAt),
        by: r.userName,
        source: r.source === "PURCHASE" ? "goods received" : r.source === "IMPORT" ? "Excel import" : null,
        changes: [],
      };
      byProduct.set(r.productId, p);
    }
    const existing = p.changes.find((c) => c.kind === r.kind);
    if (existing) {
      // Rows come newest first, so an older row only moves the starting price back.
      existing.oldKobo = r.oldKobo;
    } else {
      p.changes.push({ kind: r.kind, label: priceKindLabel(r.kind), oldKobo: r.oldKobo, newKobo: r.newKobo });
    }
  }
  // A price that went up and back down again has not changed on the shelf.
  const products = [...byProduct.values()]
    .map((p) => ({
      ...p,
      // Selling price first, the shop's own units next, cost last.
      changes: p.changes
        .filter((c) => c.oldKobo !== c.newKobo)
        .sort((a, b) => kindOrder(a.kind) - kindOrder(b.kind)),
    }))
    .filter((p) => p.changes.length > 0);
  if (products.length === 0) return null;

  return <PriceChangesList products={products} />;
}

function kindOrder(kind: string): number {
  if (kind === "COST") return 100;
  const i = (PRICE_KINDS as readonly string[]).indexOf(kind);
  return i === -1 ? 50 : i;
}
