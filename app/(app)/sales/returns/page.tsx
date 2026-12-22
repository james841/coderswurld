import Link from "next/link";
import { BackLink } from "@/components/ui/BackLink";
import { CalendarDays, PackageOpen, Search, Undo2, Wallet } from "lucide-react";

import { prisma } from "@/lib/db";
import { requireTenant } from "@/lib/auth";
import { pinnedBranch } from "@/lib/branchScope";
import { addDays, anchorOf } from "@/lib/period";
import { dayRange, isoDateInZone } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { canReturnSale } from "@/lib/saleReturn";

import { PageHeader } from "@/components/ui/PageHeader";
import { NoAccess } from "@/components/ui/NoAccess";
import { ReturnsClient, type SoldLine } from "./ReturnsClient";

/**
 * Returns: find an item a cashier sold on a day and put it back into stock.
 * Search by product, narrow by cashier and day, press Return on the line.
 * The right side lists every return made that day, with who and why.
 * Admins and managers only.
 */
export const dynamic = "force-dynamic";
export const metadata = { title: "Returns" };

const LIMIT = 150;

export default async function ReturnsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireTenant();
  const { org, user } = session;
  if (!canReturnSale(user)) return <NoAccess what="returns" />;

  const query = await searchParams;
  const str = (k: string) => (typeof query[k] === "string" ? (query[k] as string) : "");
  const today = isoDateInZone(new Date(), org.timezone);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(str("date")) && str("date") <= today ? str("date") : today;
  const { start, end } = dayRange(anchorOf(day), org.timezone);
  const branchId = pinnedBranch(session)?.id ?? null;
  const by = str("by") || undefined;
  const q = str("q").trim();

  const saleWhere = {
    organizationId: org.id,
    soldAt: { gte: start, lt: end },
    ...(branchId ? { branchId } : {}),
  };

  const [lines, cashiers, returns] = await Promise.all([
    prisma.saleItem.findMany({
      where: {
        quantity: { gt: 0 },
        sale: { ...saleWhere, status: "COMPLETED", ...(by ? { cashierId: by } : {}) },
        ...(q
          ? {
              OR: [
                { productName: { contains: q, mode: "insensitive" as const } },
                { sku: { contains: q, mode: "insensitive" as const } },
                { barcode: q },
                { sale: { receiptNo: { contains: q, mode: "insensitive" as const } } },
              ],
            }
          : {}),
      },
      orderBy: { sale: { soldAt: "desc" } },
      take: LIMIT,
      select: {
        id: true,
        productName: true,
        unit: true,
        quantity: true,
        returnedQty: true,
        lineTotalKobo: true,
        discountKobo: true,
        unitCostKobo: true,
        sellUnit: true,
        sellSize: true,
        sellName: true,
        sale: {
          select: {
            id: true,
            receiptNo: true,
            soldAt: true,
            subtotalKobo: true,
            discountKobo: true,
            taxKobo: true,
            totalKobo: true,
            balanceKobo: true,
            cashier: { select: { name: true } },
            items: { select: { discountKobo: true } },
          },
        },
      },
    }),
    prisma.sale.groupBy({
      by: ["cashierId"],
      where: saleWhere,
      _count: { _all: true },
    }),
    prisma.saleReturn.findMany({
      where: {
        organizationId: org.id,
        createdAt: { gte: start, lt: end },
        ...(branchId ? { branchId } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 200,
    }),
  ]);

  const people = cashiers.length
    ? await prisma.user.findMany({
        where: { id: { in: cashiers.map((c) => c.cashierId) } },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      })
    : [];

  const sold: SoldLine[] = lines.map((l) => ({
    sale: {
      id: l.sale.id,
      receiptNo: l.sale.receiptNo,
      soldAt: l.sale.soldAt.toISOString(),
      subtotalKobo: l.sale.subtotalKobo,
      discountKobo: l.sale.discountKobo,
      taxKobo: l.sale.taxKobo,
      totalKobo: l.sale.totalKobo,
      balanceKobo: l.sale.balanceKobo,
      lineDiscountsKobo: l.sale.items.reduce((n, i) => n + i.discountKobo, 0),
      cashierName: l.sale.cashier.name,
    },
    line: {
      id: l.id,
      productName: l.productName,
      unit: l.unit,
      quantity: l.quantity,
      returnedQty: l.returnedQty,
      lineTotalKobo: l.lineTotalKobo,
      discountKobo: l.discountKobo,
      unitCostKobo: l.unitCostKobo,
      sellUnit: l.sellUnit,
      sellSize: l.sellSize,
      sellName: l.sellName,
    },
  }));

  const refunded = returns.reduce((n, r) => n + r.refundKobo, 0);
  const receiptsTouched = new Set(returns.map((r) => r.saleId)).size;
  const timeFmt = new Intl.DateTimeFormat("en-NG", { timeZone: org.timezone, hour: "numeric", minute: "2-digit" });
  const dayLabel =
    day === today
      ? "Today"
      : day === addDays(today, -1)
        ? "Yesterday"
        : new Intl.DateTimeFormat("en-NG", { timeZone: org.timezone, weekday: "long", day: "numeric", month: "long" }).format(
            anchorOf(day),
          );
  const dayLink = (d: string) => {
    const p = new URLSearchParams();
    if (d !== today) p.set("date", d);
    if (by) p.set("by", by);
    if (q) p.set("q", q);
    return `/sales/returns${p.size ? `?${p}` : ""}`;
  };

  return (
    <>
      <BackLink from={["/sales"]} fallback="/sales" className="mb-2 inline-flex items-center gap-1 text-sm font-semibold text-ink-500 hover:text-ink-900">
        Sales
      </BackLink>
      <PageHeader
        title="Returns"
        subtitle="Find an item a cashier sold and put it back into stock. The money comes off that receipt and the day's sales."
      />

      {/* Day, cashier, product */}
      <form action="/sales/returns" className="card mb-4 overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-hairline bg-canvas px-4 py-2.5">
          <CalendarDays className="size-4 text-ink-500" />
          {[today, addDays(today, -1), addDays(today, -2)].map((d) => (
            <Link
              key={d}
              href={dayLink(d)}
              className={`btn btn-sm ${d === day ? "btn-navy" : "btn-outline"}`}
            >
              {d === today ? "Today" : d === addDays(today, -1) ? "Yesterday" : "2 days ago"}
            </Link>
          ))}
          <label className="ml-auto flex items-center gap-2 text-xs font-semibold text-ink-600">
            Other day
            <input type="date" name="date" defaultValue={day} max={today} className="input h-9 w-auto" />
          </label>
        </div>
        <div className="grid gap-2 p-4 sm:grid-cols-[minmax(0,1fr)_14rem_auto] sm:items-end">
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-600">Product, barcode or receipt number</span>
            <span className="relative block">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-400" />
              <input name="q" defaultValue={q} placeholder="e.g. Peak milk, or IKJ-000041" className="input h-11 pl-9 text-base" autoFocus />
            </span>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-600">Sold by</span>
            <select name="by" defaultValue={by ?? ""} className="select h-11 w-full">
              <option value="">Every cashier</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="btn btn-primary h-11">
            <Search className="size-4" /> Find
          </button>
        </div>
      </form>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        {/* What was sold */}
        <section>
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-bold text-ink-900">
              Sold {dayLabel.toLowerCase() === "today" ? "today" : `on ${dayLabel}`}
              {q ? <span className="font-normal text-ink-500"> · matching &ldquo;{q}&rdquo;</span> : null}
            </h2>
            <span className="text-xs text-ink-500">
              {sold.length >= LIMIT ? `First ${LIMIT}. Search to narrow it down.` : `${sold.length} item${sold.length === 1 ? "" : "s"}`}
            </span>
          </div>
          <ReturnsClient lines={sold} timezone={org.timezone} />
        </section>

        {/* What was returned */}
        <aside className="space-y-3">
          <div className="texture-waves overflow-hidden rounded-2xl bg-navy-900 p-4 text-white">
            <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-brand-300">Returned {dayLabel.toLowerCase()}</p>
            <div className="mt-2 grid grid-cols-3 gap-2">
              <Stat icon={<PackageOpen className="size-4" />} value={String(returns.length)} label="items" />
              <Stat icon={<Wallet className="size-4" />} value={formatNaira(refunded)} label="given back" />
              <Stat icon={<Undo2 className="size-4" />} value={String(receiptsTouched)} label="receipts" />
            </div>
          </div>

          <div className="card overflow-hidden">
            {returns.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
                <Undo2 className="size-7 text-ink-300" />
                <p className="text-sm font-semibold text-ink-800">Nothing returned {dayLabel.toLowerCase() === "today" ? "today" : "that day"}</p>
                <p className="text-xs text-ink-500">Each return shows here with who did it and why.</p>
              </div>
            ) : (
              <ul className="divide-y divide-hairline">
                {returns.map((r) => (
                  <li key={r.id} className="px-4 py-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-bold text-ink-950">{r.productName}</p>
                        <p className="text-xs text-ink-600">
                          {r.label}
                          {r.kind === "WHOLE" ? (
                            <span className="ml-1.5 rounded bg-bad-50 px-1.5 py-0.5 text-[10px] font-bold uppercase text-bad-700">Whole receipt</span>
                          ) : null}
                        </p>
                      </div>
                      <p className="tabular shrink-0 text-sm font-extrabold text-good-700">{formatNaira(r.refundKobo)}</p>
                    </div>
                    <p className="mt-1 text-xs text-ink-500">
                      <span className="font-semibold text-ink-700">{timeFmt.format(r.createdAt)}</span> · by {r.userName} ·{" "}
                      <Link href={`/sales/${r.saleId}`} className="font-semibold text-navy-700 hover:underline">
                        {r.receiptNo}
                      </Link>
                      {r.cashierName ? ` (sold by ${r.cashierName})` : ""}
                    </p>
                    <p className="mt-0.5 text-xs italic text-ink-500">&ldquo;{r.reason}&rdquo;</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>
      </div>
    </>
  );
}

function Stat({ icon, value, label }: { icon: React.ReactNode; value: string; label: string }) {
  return (
    <div className="rounded-xl bg-white/10 px-2.5 py-2 ring-1 ring-white/10">
      <span className="text-white/60">{icon}</span>
      <p className="tabular mt-0.5 truncate text-base font-extrabold">{value}</p>
      <p className="text-[11px] text-white/65">{label}</p>
    </div>
  );
}
