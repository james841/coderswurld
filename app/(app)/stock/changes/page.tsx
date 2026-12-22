import Link from "next/link";
import { BackLink } from "@/components/ui/BackLink";
import { ArrowDownRight, ArrowUpRight, ClipboardList, Search } from "lucide-react";

import { prisma } from "@/lib/db";
import { requireTenant } from "@/lib/auth";
import { hasPermission } from "@/lib/permissions";
import { PERMISSIONS, MOVEMENT_LABELS, type MovementType } from "@/lib/constants";
import { dayRange, isoDateInZone } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { addDays, anchorOf, parsePeriod, periodLabel } from "@/lib/period";
import { pinnedBranch } from "@/lib/branchScope";

import { PageHeader } from "@/components/ui/PageHeader";
import { NoAccess } from "@/components/ui/NoAccess";
import { PeriodPicker } from "@/components/ui/PeriodPicker";

/**
 * Stock changes: every time someone changed stock by hand. Recounts, damaged
 * and expired goods taken off, stock found or corrected, and the opening stock
 * entered with a new product. Each row says who did it, the date and the
 * exact time, what the count was before and after, and the reason given.
 *
 * Sales and goods received are not here: they have their own records (receipts
 * and purchases). This page is for the changes nobody else would notice.
 */
export const dynamic = "force-dynamic";
export const metadata = { title: "Stock changes" };

const KINDS = ["RECOUNT", "ADJUSTMENT", "DAMAGE", "EXPIRED", "OPENING", "RETURN"] as const;
const LIMIT = 500;

const KIND_TONE: Record<string, string> = {
  RECOUNT: "bg-navy-50 text-navy-700 ring-navy-200",
  ADJUSTMENT: "bg-ink-50 text-ink-700 ring-ink-200",
  DAMAGE: "bg-bad-50 text-bad-700 ring-bad-200",
  EXPIRED: "bg-warn-50 text-warn-700 ring-warn-200",
  OPENING: "bg-good-50 text-good-700 ring-good-200",
  RETURN: "bg-brand-50 text-brand-700 ring-brand-200",
};

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

function fmtQty(n: number): string {
  return n.toLocaleString("en-NG", { maximumFractionDigits: 3 });
}

export default async function StockChangesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireTenant();
  const { org, user } = session;
  if (!hasPermission(user, PERMISSIONS.STOCK_ADJUST) && !hasPermission(user, PERMISSIONS.REPORTS_VIEW)) {
    return <NoAccess what="the stock change history" />;
  }
  const canSeeCost = hasPermission(user, PERMISSIONS.PRODUCTS_COST_VIEW);

  const query = await searchParams;
  const str = (k: string) => (typeof query[k] === "string" ? (query[k] as string) : "");
  const today = isoDateInZone(new Date(), org.timezone);
  // Default: the last 7 days, so the page opens on something useful.
  const hasPeriod = Boolean(query.date || query.month || query.from || query.to);
  const weekAgo = addDays(today, -6);
  const shown = parsePeriod(hasPeriod ? query : { from: weekAgo, to: today }, today);
  const start = dayRange(anchorOf(shown.from), org.timezone).start;
  const end = dayRange(anchorOf(shown.to), org.timezone).end;

  const pinned = pinnedBranch(session)?.id ?? null;
  const branchId = pinned ?? (str("branch") || undefined);
  const personId = str("by") || undefined;
  const kind = (KINDS as readonly string[]).includes(str("kind")) ? str("kind") : undefined;
  const q = str("q").trim();

  const where = {
    organizationId: org.id,
    createdAt: { gte: start, lt: end },
    type: kind ? kind : { in: [...KINDS] },
    ...(branchId ? { branchId } : {}),
    ...(personId ? { userId: personId } : {}),
    ...(q ? { product: { name: { contains: q, mode: "insensitive" as const } } } : {}),
  };

  const [rows, total, branches, people] = await Promise.all([
    prisma.stockMovement.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: LIMIT,
      select: {
        id: true,
        type: true,
        quantity: true,
        balanceAfter: true,
        unitCostKobo: true,
        reason: true,
        referenceId: true,
        referenceType: true,
        createdAt: true,
        product: { select: { id: true, name: true, unit: true, costPriceKobo: true } },
        branch: { select: { name: true } },
        user: { select: { id: true, name: true } },
      },
    }),
    prisma.stockMovement.count({ where }),
    prisma.branch.findMany({
      where: { organizationId: org.id, isActive: true },
      orderBy: [{ isMain: "desc" }, { name: "asc" }],
      select: { id: true, name: true },
    }),
    // Everyone who has ever changed stock by hand here, for the "by" filter.
    prisma.user.findMany({
      where: { movements: { some: { organizationId: org.id, type: { in: [...KINDS] } } } },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
  ]);

  let added = 0;
  let removed = 0;
  let lostKobo = 0;
  for (const r of rows) {
    if (r.quantity > 0) added += r.quantity;
    else {
      removed += -r.quantity;
      lostKobo += Math.round(-r.quantity * (r.unitCostKobo || r.product.costPriceKobo));
    }
  }
  const byPeople = new Set(rows.map((r) => r.user?.id ?? "?")).size;

  const dayFmt = new Intl.DateTimeFormat("en-NG", { timeZone: org.timezone, weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const timeFmt = new Intl.DateTimeFormat("en-NG", { timeZone: org.timezone, hour: "numeric", minute: "2-digit", second: "2-digit" });
  const days = new Map<string, typeof rows>();
  for (const r of rows) {
    const k = dayFmt.format(r.createdAt);
    const list = days.get(k) ?? [];
    list.push(r);
    days.set(k, list);
  }

  // Keep the other filters when the period changes, and vice versa.
  const keep: Record<string, string> = {
    branch: branchId && !pinned ? branchId : "",
    by: personId ?? "",
    kind: kind ?? "",
    q,
  };
  const periodKeys = ["date", "month", "from", "to"].filter((k) => str(k));
  const periodHidden = periodKeys.map((k) => <input key={k} type="hidden" name={k} value={str(k)} />);

  return (
    <>
      <BackLink from={["/stock"]} fallback="/stock" className="mb-2 inline-flex items-center gap-1 text-sm font-semibold text-ink-500 hover:text-ink-900">
        Stock
      </BackLink>
      <PageHeader
        title="Stock changes"
        subtitle="Every recount, adjustment and write-off: who did it, the date and the exact time."
      />

      <div className="mb-4">
        <PeriodPicker base="/stock/changes" period={shown} keep={keep} />
        {!hasPeriod ? <p className="mt-1.5 text-xs text-ink-500">Showing the last 7 days.</p> : null}
      </div>

      {/* Filters: who, what kind, which branch, which product */}
      <form action="/stock/changes" className="card card-pad mb-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-end">
        {periodHidden}
        <label className="col-span-2 min-w-0 sm:min-w-[14rem] sm:flex-1">
          <span className="mb-1 block text-xs font-semibold text-ink-600">Product</span>
          <span className="relative block">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-400" />
            <input name="q" defaultValue={q} placeholder="Search a product" className="input pl-9" />
          </span>
        </label>
        <label className="min-w-0">
          <span className="mb-1 block text-xs font-semibold text-ink-600">Done by</span>
          <select name="by" defaultValue={personId ?? ""} className="select w-full sm:w-auto">
            <option value="">Everyone</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0">
          <span className="mb-1 block text-xs font-semibold text-ink-600">Kind of change</span>
          <select name="kind" defaultValue={kind ?? ""} className="select w-full sm:w-auto">
            <option value="">All kinds</option>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {MOVEMENT_LABELS[k as MovementType]}
              </option>
            ))}
          </select>
        </label>
        {!pinned && branches.length > 1 ? (
          <label className="min-w-0">
            <span className="mb-1 block text-xs font-semibold text-ink-600">Branch</span>
            <select name="branch" defaultValue={branchId ?? ""} className="select w-full sm:w-auto">
              <option value="">All branches</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <div className="col-span-2 flex gap-2 sm:col-span-1">
          <button type="submit" className="btn btn-primary flex-1 sm:flex-none">
            Show
          </button>
          {q || personId || kind || (branchId && !pinned) ? (
            <Link href={`/stock/changes${periodKeys.length ? `?${periodKeys.map((k) => `${k}=${str(k)}`).join("&")}` : ""}`} className="btn btn-ghost">
              Clear
            </Link>
          ) : null}
        </div>
      </form>

      {/* Summary */}
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Changes" value={total.toLocaleString()} note={`${periodLabel(shown)} · by ${byPeople} ${byPeople === 1 ? "person" : "people"}`} />
        <Tile label="Added" value={`+${fmtQty(added)}`} tone="good" note="Units put in" />
        <Tile label="Taken out" value={`-${fmtQty(removed)}`} tone="bad" note="Units removed" />
        {canSeeCost ? (
          <Tile label="Value taken out" value={formatNaira(lostKobo)} tone="bad" note="At cost price" />
        ) : (
          <Tile label="Products" value={String(new Set(rows.map((r) => r.product.id)).size)} note="Different products" />
        )}
      </div>

      {rows.length === 0 ? (
        <div className="card card-pad flex flex-col items-center gap-2 py-10 text-center">
          <ClipboardList className="size-8 text-ink-300" />
          <p className="font-semibold text-ink-900">No stock changes in this period</p>
          <p className="max-w-sm text-sm text-ink-500">
            When anyone recounts, adjusts or writes off stock, it shows here with their name, the date and the time.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {[...days].map(([day, list]) => (
            <section key={day} className="card overflow-hidden">
              <h2 className="border-b border-hairline bg-canvas px-4 py-2 text-sm font-bold text-ink-800">
                {day} <span className="font-normal text-ink-500">· {list.length} {list.length === 1 ? "change" : "changes"}</span>
              </h2>
              <ul className="divide-y divide-hairline">
                {list.map((r) => {
                  const before = Math.round((r.balanceAfter - r.quantity) * 1000) / 1000;
                  const up = r.quantity > 0;
                  const who = r.user?.name ?? "Account removed";
                  return (
                    <li key={r.id} className="grid gap-x-4 gap-y-1.5 px-4 py-3 sm:grid-cols-[9.5rem_minmax(0,1fr)_10rem_11rem] sm:items-center">
                      <div className="flex items-center gap-2 text-sm sm:block">
                        <span className="font-bold tabular-nums text-ink-900">{timeFmt.format(r.createdAt)}</span>
                        <span className={`inline-block whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wide ring-1 sm:mt-1 ${KIND_TONE[r.type] ?? KIND_TONE.ADJUSTMENT}`}>
                          {MOVEMENT_LABELS[r.type as MovementType] ?? r.type}
                        </span>
                      </div>
                      <div className="min-w-0">
                        <Link href={`/products/${r.product.id}/edit`} className="font-semibold text-ink-950 hover:underline">
                          {r.product.name}
                        </Link>
                        <p className="line-clamp-2 text-xs text-ink-500">
                          {r.branch.name}
                          {r.referenceId ? ` · ${r.referenceId}` : ""}
                          {r.reason ? ` · "${r.reason}"` : ""}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 sm:justify-end">
                        <span className={`inline-flex items-center gap-0.5 text-base font-extrabold tabular-nums ${up ? "text-good-700" : "text-bad-700"}`}>
                          {up ? <ArrowUpRight className="size-4" /> : <ArrowDownRight className="size-4" />}
                          {up ? "+" : ""}
                          {fmtQty(r.quantity)}
                        </span>
                        <span className="text-xs tabular-nums text-ink-500">
                          {fmtQty(before)} → <strong className="text-ink-800">{fmtQty(r.balanceAfter)}</strong> {r.product.unit}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 sm:justify-end">
                        <span className="grid size-7 shrink-0 place-items-center rounded-full bg-navy-700 text-[11px] font-bold text-white">
                          {initials(who)}
                        </span>
                        <span className="min-w-0 truncate text-sm font-semibold text-ink-800">{who}</span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {total > rows.length ? (
            <p className="text-center text-sm text-ink-500">
              Showing the latest {rows.length} of {total.toLocaleString()}. Pick a shorter period or a person to see the rest.
            </p>
          ) : null}
        </div>
      )}
    </>
  );
}

function Tile({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "good" | "bad" }) {
  return (
    <div className="card card-pad">
      <p className="text-xs font-bold uppercase tracking-wide text-ink-500">{label}</p>
      <p className={`mt-1 text-2xl font-extrabold tabular-nums ${tone === "good" ? "text-good-700" : tone === "bad" ? "text-bad-700" : "text-ink-950"}`}>
        {value}
      </p>
      {note ? <p className="mt-0.5 truncate text-xs text-ink-500">{note}</p> : null}
    </div>
  );
}
