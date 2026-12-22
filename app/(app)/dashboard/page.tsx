import Link from "next/link";
import { Prisma } from "@prisma/client";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CalendarClock,
  Check,
  Coins,
  Package,
  PackageX,
  ReceiptText,
  Trophy,
  UserRound,
  Wallet,
} from "lucide-react";

import { EmptyState } from "@/components/ui/EmptyState";
import { NoAccess } from "@/components/ui/NoAccess";
import { QuickActions } from "@/components/dashboard/QuickActions";
import { CountUp, RevealSection } from "@/components/motion";
import { StatTile, percentChange } from "@/components/ui/StatTile";
import { requireTenant } from "@/lib/auth";
import {
  DEFAULT_EXPIRY_WARNING_DAYS,
  PAYMENT_METHOD_LABELS,
  PERMISSIONS,
  type PaymentMethod,
} from "@/lib/constants";
import {
  dayRange,
  daysBetween,
  formatDate,
  formatDayShort,
  formatTime,
  isoDateInZone,
  lastNDaysRange,
} from "@/lib/dates";
import { prisma } from "@/lib/db";
import { formatNaira, formatNairaCompact } from "@/lib/money";
import { hasPermission } from "@/lib/permissions";
import { PriceChangesCard } from "@/components/PriceChangesCard";

/**
 * The screen a shop owner opens first, usually on a phone, usually to answer one
 * question: how did today go, and is anything about to go wrong?
 *
 * WHY EVERYTHING IS ONE ROUND TRIP
 * --------------------------------
 * Every figure below is gathered in a single `Promise.all`. Sixteen awaited
 * statements in sequence would each pay the round trip to Postgres — tolerable
 * on a laptop next to the server, miserable over a Nigerian mobile connection
 * to a pooler. One batch, one wait.
 *
 * Nothing on this page is fetched from the browser. The whole thing renders on
 * the server and arrives as HTML, so the first paint has real numbers in it
 * rather than a grid of skeletons that resolve a second later.
 *
 * WHY TWO QUERIES ARE RAW SQL
 * ---------------------------
 * Low stock means `StockLevel.quantity <= Product.minStock` — a comparison
 * between two columns in different tables, which Prisma's `where` cannot
 * express. The alternative is reading every product and its stock row into
 * memory to compare in JavaScript: thousands of rows on every dashboard load,
 * to produce one integer. The daily revenue series is raw for the same kind of
 * reason — grouping by calendar day in the shop's timezone is a database job.
 *
 * WHAT THE READER IS ALLOWED TO SEE
 * ---------------------------------
 * Profit, cost and debt are each behind their own permission. A sub-admin
 * trusted to watch the till is not automatically trusted with the margin, and
 * the difference between those two is the whole point of granular grants. Tiles
 * the user can't hold simply aren't rendered — no greyed-out teasers.
 */

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Dashboard",
};

/** Rows pg hands back for the stock-health query. Cast to ::int in SQL. */
interface StockHealthRow {
  low: number;
  out: number;
}

/** One calendar day of trading, keyed by a "YYYY-MM-DD" string from Postgres. */
interface DaySalesRow {
  day: string;
  revenue: string | bigint | null;
  sales: number;
}

const SERIES_DAYS = 14;

export default async function DashboardPage() {
  const session = await requireTenant();
  const { org, user, branch } = session;

  if (!hasPermission(user, PERMISSIONS.DASHBOARD_VIEW)) {
    return (
      <NoAccess
        what="the dashboard"
        homeHref={hasPermission(user, PERMISSIONS.POS_SELL) ? "/pos" : null}
      />
    );
  }

  const canSeeProfit = hasPermission(user, PERMISSIONS.REPORTS_PROFIT);
  const canSeeStock = hasPermission(user, PERMISSIONS.STOCK_VIEW);
  const canSeeProducts = hasPermission(user, PERMISSIONS.PRODUCTS_VIEW);
  const canSeeSales = hasPermission(user, PERMISSIONS.SALES_VIEW);
  const canSeeDebt = hasPermission(user, PERMISSIONS.CUSTOMERS_DEBT);
  const canSeeExpenses = hasPermission(user, PERMISSIONS.EXPENSES_VIEW);
  const canSeeStaffFigures = hasPermission(user, PERMISSIONS.SALES_VIEW_ALL);

  const now = new Date();
  const tz = org.timezone;
  const today = dayRange(now, tz);
  // One millisecond before midnight is yesterday, in whatever zone the shop
  // keeps. Subtracting 24 hours would be wrong on a DST boundary.
  const yesterday = dayRange(new Date(today.start.getTime() - 1), tz);
  const series = lastNDaysRange(SERIES_DAYS, tz, now);

  /*
   * A main admin with no branch assigned sees the whole business; a user tied to
   * a branch sees only theirs. That single value decides the scope of every
   * figure on the page, which is why it's computed once here and threaded
   * through rather than re-derived per query.
   */
  const branchId = branch?.id ?? null;
  const branchScope = branchId ? { branchId } : {};
  const branchSql = branchId ? Prisma.sql`AND sl."branchId" = ${branchId}` : Prisma.empty;
  const branchSaleSql = branchId ? Prisma.sql`AND s."branchId" = ${branchId}` : Prisma.empty;

  // `soldAt`, never `createdAt`. A sale rung up offline and synced an hour later
  // belongs to the moment the customer paid, not the moment the row arrived.
  const completedSales = {
    organizationId: org.id,
    status: "COMPLETED",
    ...branchScope,
  };

  // Read first, batch second: the expiry window is a setting, and the query that
  // uses it needs the number before it can be written. One tiny indexed lookup.
  const settings = await prisma.orgSettings.findUnique({
    where: { organizationId: org.id },
    select: { expiryWarningDays: true },
  });
  const expiryWindowDays = settings?.expiryWarningDays ?? DEFAULT_EXPIRY_WARNING_DAYS;
  const expiryCutoff = new Date(today.start.getTime() + expiryWindowDays * 86_400_000);

  const [
    todayTotals,
    yesterdayTotals,
    todayItems,
    byMethod,
    byCashier,
    staff,
    stockHealth,
    expiringSoon,
    expiredCount,
    recentSales,
    topProducts,
    daySeries,
    debt,
    todayExpenses,
    subscription,
    productCount,
  ] = await Promise.all([
    prisma.sale.aggregate({
      where: { ...completedSales, soldAt: { gte: today.start, lt: today.end } },
      _sum: { totalKobo: true, profitKobo: true, balanceKobo: true },
      _count: { _all: true },
    }),

    prisma.sale.aggregate({
      where: { ...completedSales, soldAt: { gte: yesterday.start, lt: yesterday.end } },
      _sum: { totalKobo: true, profitKobo: true },
      _count: { _all: true },
    }),

    prisma.saleItem.aggregate({
      where: {
        organizationId: org.id,
        sale: { ...completedSales, soldAt: { gte: today.start, lt: today.end } },
      },
      _sum: { quantity: true },
    }),

    prisma.sale.groupBy({
      by: ["paymentMethod"],
      where: { ...completedSales, soldAt: { gte: today.start, lt: today.end } },
      _sum: { totalKobo: true },
      _count: { _all: true },
    }),

    /*
     * "Every detail of today's sales by the cashier" — the requirement this
     * table exists for. Backed by the [organizationId, cashierId, soldAt] index,
     * so it stays an index scan over one day rather than a table sweep.
     */
    prisma.sale.groupBy({
      by: ["cashierId"],
      where: { ...completedSales, soldAt: { gte: today.start, lt: today.end } },
      _sum: { totalKobo: true, profitKobo: true },
      _count: { _all: true },
      orderBy: { _sum: { totalKobo: "desc" } },
    }),

    // Fetched in the same batch and joined in memory. A staff list is tens of
    // rows; a correlated lookup per cashier would be a query per row.
    prisma.user.findMany({
      where: { organizationId: org.id },
      select: { id: true, name: true, role: true },
    }),

    prisma.$queryRaw<StockHealthRow[]>`
      SELECT
        COUNT(DISTINCT CASE
          WHEN p."minStock" > 0 AND sl.quantity <= p."minStock" THEN sl."productId"
        END)::int AS low,
        COUNT(DISTINCT CASE
          WHEN sl.quantity <= 0 THEN sl."productId"
        END)::int AS out
      FROM "StockLevel" sl
      JOIN "Product" p ON p.id = sl."productId"
      WHERE sl."organizationId" = ${org.id}
        AND p."isActive" = true
        ${branchSql}
    `,

    prisma.product.count({
      where: {
        organizationId: org.id,
        isActive: true,
        trackExpiry: true,
        expiryDate: { gte: today.start, lte: expiryCutoff },
      },
    }),

    prisma.product.count({
      where: {
        organizationId: org.id,
        isActive: true,
        trackExpiry: true,
        expiryDate: { lt: today.start },
      },
    }),

    // Not filtered to COMPLETED: a void that happened five minutes ago is
    // exactly the kind of thing an owner opens this page to notice.
    prisma.sale.findMany({
      where: { organizationId: org.id, ...branchScope },
      orderBy: { soldAt: "desc" },
      take: 6,
      select: {
        id: true,
        receiptNo: true,
        soldAt: true,
        totalKobo: true,
        status: true,
        paymentMethod: true,
        cashier: { select: { name: true } },
      },
    }),

    // SaleItem snapshots the product name, so the leaderboard needs no join —
    // and still reads correctly for a product that was renamed or deleted since.
    prisma.saleItem.groupBy({
      by: ["productName"],
      where: {
        organizationId: org.id,
        sale: { ...completedSales, soldAt: { gte: today.start, lt: today.end } },
      },
      _sum: { quantity: true, lineTotalKobo: true },
      orderBy: { _sum: { lineTotalKobo: "desc" } },
      take: 5,
    }),

    /*
     * Prisma maps DateTime to `timestamp(3)` without a zone, storing UTC. To
     * group by the shop's own calendar day it has to be reinterpreted — hence
     * AT TIME ZONE twice — and rendered to text here rather than as a `date`,
     * because node-postgres parses a bare date into the *server's* local
     * midnight, which would shift every bucket by a day on a machine running
     * behind UTC.
     *
     * SUM over int4 promotes to bigint, which arrives as a string. A busy
     * supermarket can clear ₦21.4m in kobo in a day, so this genuinely matters.
     */
    prisma.$queryRaw<DaySalesRow[]>`
      SELECT
        to_char(s."soldAt" AT TIME ZONE 'UTC' AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day,
        SUM(s."totalKobo")::bigint AS revenue,
        COUNT(*)::int AS sales
      FROM "Sale" s
      WHERE s."organizationId" = ${org.id}
        AND s.status = 'COMPLETED'
        AND s."soldAt" >= ${series.start}
        AND s."soldAt" < ${series.end}
        ${branchSaleSql}
      GROUP BY 1
      ORDER BY 1
    `,

    prisma.customer.aggregate({
      where: { organizationId: org.id, balanceKobo: { gt: 0 } },
      _sum: { balanceKobo: true },
      _count: { _all: true },
    }),

    prisma.expense.aggregate({
      where: {
        organizationId: org.id,
        ...branchScope,
        expenseDate: { gte: today.start, lt: today.end },
      },
      _sum: { amountKobo: true },
      _count: { _all: true },
    }),

    prisma.subscription.findFirst({
      where: { organizationId: org.id, status: "ACTIVE" },
      orderBy: { expiresAt: "desc" },
      select: { expiresAt: true, plan: true },
    }),

    prisma.product.count({ where: { organizationId: org.id, isActive: true } }),
  ]);

  const revenueToday = todayTotals._sum.totalKobo ?? 0;
  const revenueYesterday = yesterdayTotals._sum.totalKobo ?? 0;
  const salesToday = todayTotals._count._all;
  const salesYesterday = yesterdayTotals._count._all;
  const profitToday = todayTotals._sum.profitKobo ?? 0;
  const itemsToday = todayItems._sum.quantity ?? 0;
  const creditToday = todayTotals._sum.balanceKobo ?? 0;

  const lowStock = stockHealth[0]?.low ?? 0;
  const outOfStock = stockHealth[0]?.out ?? 0;
  const expensesToday = todayExpenses._sum.amountKobo ?? 0;
  const debtTotal = debt._sum.balanceKobo ?? 0;

  const staffById = new Map(staff.map((member) => [member.id, member]));

  const subscriptionDaysLeft = subscription
    ? daysBetween(now, subscription.expiresAt)
    : null;

  // Build the full run of days so a quiet Sunday renders as a gap rather than
  // disappearing and silently shortening the chart.
  const byDay = new Map(
    daySeries.map((row) => [row.day, { revenue: Number(row.revenue ?? 0), sales: row.sales }]),
  );
  const chart = Array.from({ length: SERIES_DAYS }, (_, index) => {
    const offset = SERIES_DAYS - 1 - index;
    const date = new Date(today.start.getTime() - offset * 86_400_000);
    const key = isoDateInZone(date, tz);
    const row = byDay.get(key);
    return {
      key,
      date,
      revenue: row?.revenue ?? 0,
      sales: row?.sales ?? 0,
      isToday: offset === 0,
    };
  });
  const chartPeak = Math.max(...chart.map((d) => d.revenue), 1);
  const chartScale = niceCeil(chartPeak);
  const bestDay = chart.reduce<(typeof chart)[number] | null>(
    (best, d) => (!best || d.revenue > best.revenue ? d : best),
    null,
  );
  const PAY_COLORS = ["bg-navy-700", "bg-navy-400", "bg-navy-200", "bg-ink-400", "bg-ink-200"];
  const payments = byMethod
    .slice()
    .sort((a, b) => (b._sum.totalKobo ?? 0) - (a._sum.totalKobo ?? 0))
    .map((row, i) => {
      const amount = row._sum.totalKobo ?? 0;
      return {
        method: row.paymentMethod,
        label: PAYMENT_METHOD_LABELS[row.paymentMethod as PaymentMethod] ?? row.paymentMethod,
        amount,
        count: row._count._all,
        share: revenueToday > 0 ? (amount / revenueToday) * 100 : 0,
        color: PAY_COLORS[Math.min(i, PAY_COLORS.length - 1)]!,
      };
    });
  const chartTotal = chart.reduce((sum, d) => sum + d.revenue, 0);

  const attention =
    (canSeeProducts ? expiredCount + expiringSoon : 0) +
    (canSeeStock ? lowStock + outOfStock : 0);

  const brandNew = productCount === 0;

  const revenueDelta = percentChange(revenueToday, revenueYesterday);
  const heroFigures: { label: string; value: string; note: string; href?: string }[] = [
    {
      label: "Sales",
      value: salesToday.toLocaleString("en-NG"),
      note: `${salesYesterday} yesterday`,
      href: canSeeSales ? "/sales" : undefined,
    },
    {
      label: "Items sold",
      value: itemsToday.toLocaleString("en-NG", { maximumFractionDigits: 2 }),
      note: salesToday > 0 ? `${(itemsToday / salesToday).toFixed(1)} per sale` : "none yet",
    },
    canSeeProfit
      ? {
          label: "Profit",
          value: formatNairaCompact(profitToday),
          note: revenueToday > 0 ? `${Math.round((profitToday / revenueToday) * 100)}% margin` : "none yet",
        }
      : {
          label: "Average sale",
          value: salesToday > 0 ? formatNairaCompact(Math.round(revenueToday / salesToday)) : "None",
          note: "per sale",
        },
  ];

  // The hour in the shop's own timezone, not the server's: a server in Europe
  // must not wish a Lagos shop good morning at lunchtime.
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "numeric", hourCycle: "h23" }).format(now),
  );
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";

  return (
    <>
      {/*
        The one panel the eye lands on: how today is going, in one number,
        against yesterday. Flat navy, white type. Everything else on the page
        stays white so this reads first.
      */}
      <section
        aria-labelledby="today-title"
        className="mb-5 overflow-hidden rounded-2xl bg-navy-950 text-white ring-1 ring-white/10"
      >
        <div className="grid gap-6 p-5 sm:p-7 lg:grid-cols-[1.25fr_1fr] lg:items-end">
          <div className="min-w-0">
            <h1 id="today-title" className="text-2xl font-bold tracking-tight text-balance text-white sm:text-[1.75rem]">
              {greeting}
              {user.name ? `, ${user.name.split(" ")[0]}` : ""}
            </h1>
            <p className="mt-1 text-sm text-white/70">
              {formatDate(now, tz)}
              {branch ? ` at ${branch.name}` : org.name ? ` at ${org.name}` : ""}
            </p>

            <p className="mt-7 text-sm font-medium text-white/75">Taken today</p>
            <p className="mt-1 text-[2.5rem] leading-none font-bold tracking-tight tabular sm:text-5xl">
              <CountUp value={revenueToday} kind="naira" />
            </p>
            <p className="mt-3 flex flex-wrap items-center gap-x-1.5 text-sm text-white/80">
              {revenueDelta === null ? (
                <>Nothing was sold yesterday, so there&apos;s nothing to compare with yet.</>
              ) : revenueToday === 0 ? (
                revenueYesterday === 0 ? (
                  <>No sales yet today. Yesterday was quiet too.</>
                ) : (
                  <span>
                    No sales yet today. Yesterday you took{" "}
                    <span className="tabular font-semibold text-white">{formatNaira(revenueYesterday)}</span>.
                  </span>
                )
              ) : (
                <>
                  <span
                    className={`inline-flex items-center gap-0.5 font-bold ${
                      revenueDelta >= 0 ? "text-good-200" : "text-bad-200"
                    }`}
                  >
                    {revenueDelta >= 0 ? (
                      <ArrowUpRight className="size-4" />
                    ) : (
                      <ArrowDownRight className="size-4" />
                    )}
                    {Math.abs(Math.round(revenueDelta))}%
                  </span>
                  {revenueDelta >= 0 ? "more than" : "less than"} yesterday&apos;s{" "}
                  <span className="tabular font-semibold text-white">{formatNaira(revenueYesterday)}</span>
                </>
              )}
            </p>
          </div>

          <dl className="grid grid-cols-3 gap-2 sm:gap-3">
            {heroFigures.map((f) => {
              const inner = (
                <>
                  <dt className="text-xs font-medium text-white/70">{f.label}</dt>
                  <dd className="mt-1 truncate text-lg font-bold tabular text-white sm:text-xl">{f.value}</dd>
                  <dd className="mt-0.5 truncate text-xs text-white/65">{f.note}</dd>
                </>
              );
              return f.href ? (
                <Link
                  key={f.label}
                  href={f.href}
                  className="min-w-0 rounded-xl bg-white/[0.07] p-3 transition-colors duration-150 hover:bg-white/[0.12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:p-4"
                >
                  {inner}
                </Link>
              ) : (
                <div key={f.label} className="min-w-0 rounded-xl bg-white/[0.07] p-3 sm:p-4">
                  {inner}
                </div>
              );
            })}
          </dl>
        </div>
      </section>

      {/*
        The four things people come here to DO, before any of the things they
        come here to read. Each is one tap from the first screen of the day.
      */}
      <QuickActions
        canSell={hasPermission(user, PERMISSIONS.POS_SELL)}
        canAddProduct={hasPermission(user, PERMISSIONS.PRODUCTS_CREATE)}
        canReceive={hasPermission(user, PERMISSIONS.PURCHASES_MANAGE)}
        canFileReceipt={hasPermission(user, PERMISSIONS.RECEIPTS_MANAGE)}
      />

      {canSeeProducts ? (
        <PriceChangesCard
          organizationId={org.id}
          timeZone={org.timezone}
          showCost={hasPermission(user, PERMISSIONS.PRODUCTS_COST_VIEW)}
        />
      ) : null}

      {/*
        The subscription warning outranks everything else on the page. A shop
        that loses its till on a Saturday morning because nobody read an email in
        November has been failed by this software, not by its own filing.
      */}
      {subscriptionDaysLeft !== null && subscriptionDaysLeft <= 30 ? (
        <div className="card card-pad mb-4 border-warn-200 bg-warn-50">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 size-5 shrink-0 text-warn-700" />
            <div className="min-w-0">
              <p className="text-sm font-bold text-warn-700">
                {subscriptionDaysLeft <= 0
                  ? "Your subscription has run out"
                  : `Your subscription ends in ${subscriptionDaysLeft} ${
                      subscriptionDaysLeft === 1 ? "day" : "days"
                    }`}
              </p>
              <p className="mt-0.5 text-sm leading-relaxed text-ink-700">
                {subscription
                  ? `Cover runs to ${formatDate(subscription.expiresAt, tz)}. `
                  : ""}
                Renew before then and nothing changes — the till keeps working and
                nobody at the counter notices. Settings has the renewal details.
              </p>
              <Link href="/settings" className="btn btn-outline btn-sm mt-3">
                Renewal details
              </Link>
            </div>
          </div>
        </div>
      ) : null}

      {brandNew ? (
        <div className="mb-4">
          <EmptyState
            icon={Package}
            title="Your shop is empty — let's fill it"
            body="Add your products once and everything else follows: the till can scan them, stock starts counting down with every sale, and this page starts showing you real numbers."
            action={
              <>
                {hasPermission(user, PERMISSIONS.PRODUCTS_CREATE) ? (
                  <Link href="/products/add" className="btn btn-primary btn-sm">
                    Add a product
                  </Link>
                ) : null}
                {hasPermission(user, PERMISSIONS.PRODUCTS_IMPORT) ? (
                  <Link href="/products/import" className="btn btn-outline btn-sm">
                    Import from Excel
                  </Link>
                ) : null}
              </>
            }
          />
        </div>
      ) : null}

      {/* ── What needs attention ──────────────────────────────────────────── */}
      {attention > 0 ? (
        <RevealSection className="mb-5">
          <h2 className="mb-3 text-base font-bold text-ink-950">Needs your attention</h2>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {canSeeProducts && expiredCount > 0 ? (
              <StatTile
                icon={CalendarClock}
                label="Expired"
                value={String(expiredCount)}
                note={expiredCount === 1 ? "product on the shelf" : "products on the shelf"}
                href="/products?filter=expired"
                tone="bad"
              />
            ) : null}
            {canSeeProducts && expiringSoon > 0 ? (
              <StatTile
                icon={CalendarClock}
                label="Expiring soon"
                value={String(expiringSoon)}
                note={`within ${expiryWindowDays} days`}
                href="/products?filter=expiring"
                tone="warn"
              />
            ) : null}
            {canSeeStock && outOfStock > 0 ? (
              <StatTile
                icon={PackageX}
                label="Out of stock"
                value={String(outOfStock)}
                note="nothing left to sell"
                href="/stock?filter=out"
                tone="bad"
              />
            ) : null}
            {canSeeStock && lowStock > 0 ? (
              <StatTile
                icon={Package}
                label="Running low"
                value={String(lowStock)}
                note="at or below minimum"
                href="/stock?filter=low"
                tone="warn"
              />
            ) : null}
          </div>
        </RevealSection>
      ) : canSeeStock || canSeeProducts ? (
        <p className="mb-5 flex items-center gap-2 text-sm text-ink-600">
          <span className="grid size-5 place-items-center rounded-full bg-good-50 text-good-700">
            <Check className="size-3.5" />
          </span>
          Nothing expiring, nothing running out. Stock and expiry dates are being
          watched.
        </p>
      ) : null}

      {/* ── Two columns: the 14-day trend, and how today was paid ─────────── */}
      <RevealSection className="mb-5 grid gap-4 lg:grid-cols-[1.6fr_1fr]">
        <div className="card card-pad">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div>
              <h2 className="text-base font-bold text-ink-950">Sales, last {SERIES_DAYS} days</h2>
              <p className="mt-0.5 text-sm text-ink-600">
                <span className="tabular font-semibold text-ink-950">{formatNaira(chartTotal)}</span> in total
                {chartTotal > 0 ? (
                  <>
                    , about{" "}
                    <span className="tabular font-semibold text-ink-950">
                      {formatNairaCompact(Math.round(chartTotal / SERIES_DAYS / 100) * 100)}
                    </span>{" "}
                    a day
                  </>
                ) : null}
              </p>
            </div>
            {bestDay && bestDay.revenue > 0 ? (
              <p className="text-right text-sm text-ink-600">
                Best day
                <span className="block tabular font-semibold text-ink-950">
                  {formatNaira(bestDay.revenue)}{" "}
                  <span className="font-normal text-ink-500">on {formatDayShort(bestDay.date, tz)}</span>
                </span>
              </p>
            ) : null}
          </div>

          {chartTotal === 0 ? (
            <p className="py-10 text-center text-sm text-ink-500">
              No sales recorded in this period yet.
            </p>
          ) : (
            <>
              {/*
                Bars, not a charting library: fourteen numbers don't justify
                50KB of JavaScript on a metered connection. Three light guide
                lines give the bars a scale; today is the dark bar.
              */}
              <div className="flex gap-2">
                <div className="flex h-44 w-11 shrink-0 flex-col justify-between text-right text-xs tabular text-ink-500">
                  <span className="-translate-y-1/2">{formatNairaCompact(chartScale)}</span>
                  <span>{formatNairaCompact(chartScale / 2)}</span>
                  <span className="translate-y-1/2">₦0</span>
                </div>
                <div className="relative h-44 flex-1">
                  <div aria-hidden className="absolute inset-x-0 top-0 border-t border-dashed border-ink-100" />
                  <div aria-hidden className="absolute inset-x-0 top-1/2 border-t border-dashed border-ink-100" />
                  <div aria-hidden className="absolute inset-x-0 bottom-0 border-t border-ink-200" />
                  <div
                    className="relative flex h-full items-end gap-1 sm:gap-1.5"
                    role="img"
                    aria-label={`Daily sales for the last ${SERIES_DAYS} days`}
                  >
                    {chart.map((day) => {
                      const height = day.revenue > 0 ? Math.max((day.revenue / chartScale) * 100, 3) : 0;
                      return (
                        <div key={day.key} className="group relative flex h-full flex-1 flex-col justify-end">
                          {day.revenue > 0 ? (
                            <div
                              className={`w-full rounded-t-md transition-colors duration-150 ${
                                day.isToday ? "bg-navy-700" : "bg-navy-200 group-hover:bg-navy-400"
                              }`}
                              style={{ height: `${height}%` }}
                            />
                          ) : (
                            <div className="mx-auto h-1 w-1 rounded-full bg-ink-200" />
                          )}
                          <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1.5 hidden -translate-x-1/2 rounded-lg bg-ink-950 px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap text-white shadow-lg group-hover:block">
                            {formatNaira(day.revenue)}
                            <span className="ml-1.5 font-normal text-ink-300">
                              {day.sales} {day.sales === 1 ? "sale" : "sales"}, {formatDayShort(day.date, tz)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
              <div className="mt-2 flex gap-2">
                <span className="w-11 shrink-0" />
                <div className="flex flex-1 gap-1 text-center text-xs tabular text-ink-500 sm:gap-1.5">
                  {chart.map((day, i) => (
                    <span
                      key={day.key}
                      className={`flex-1 ${day.isToday ? "font-semibold text-ink-950" : ""} ${
                        i === 0 || day.isToday ? "" : "hidden sm:block"
                      }`}
                    >
                      {day.isToday ? "Today" : day.date.toLocaleDateString("en-NG", { timeZone: tz, day: "numeric" })}
                    </span>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>

        <div className="card card-pad">
          <h2 className="text-base font-bold text-ink-950">How today was paid</h2>
          {payments.length === 0 ? (
            <p className="py-10 text-center text-sm text-ink-500">Nothing taken yet today.</p>
          ) : (
            <>
              {/* One bar split by method, then the same split spelled out. */}
              <div className="mt-4 flex h-3 gap-0.5 overflow-hidden rounded-full" aria-hidden>
                {payments.map((row) => (
                  <span
                    key={row.method}
                    className={`h-full ${row.color}`}
                    style={{ width: `${Math.max(row.share, 2)}%` }}
                  />
                ))}
              </div>
              <ul className="mt-4 flex flex-col gap-3">
                {payments.map((row) => (
                  <li key={row.method} className="flex items-center gap-3 text-sm">
                    <span className={`size-2.5 shrink-0 rounded-full ${row.color}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-ink-900">{row.label}</span>
                      <span className="block text-xs text-ink-500">
                        {row.count} {row.count === 1 ? "sale" : "sales"}, {Math.round(row.share)}%
                      </span>
                    </span>
                    <span className="tabular shrink-0 font-semibold text-ink-950">{formatNaira(row.amount)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}

          {creditToday > 0 ? (
            <p className="mt-4 rounded-lg bg-warn-50 px-3 py-2.5 text-sm leading-relaxed text-ink-700">
              <span className="font-semibold text-warn-700">{formatNaira(creditToday)}</span> of today&apos;s
              total went out on credit and hasn&apos;t been collected yet.
            </p>
          ) : null}
        </div>
      </RevealSection>

      {/* ── Who sold what today ───────────────────────────────────────────── */}
      {canSeeStaffFigures ? (
        <RevealSection className="mb-5">
          <div className="card overflow-hidden">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-hairline px-4 py-3">
              <div>
                <h2 className="text-base font-bold text-ink-950">Today, by cashier</h2>
                <p className="text-xs text-ink-500">Click a cashier to see every product they sold</p>
              </div>
              {canSeeSales ? (
                <Link href="/sales" className="text-sm font-semibold text-navy-700 hover:underline">
                  All sales
                </Link>
              ) : null}
            </div>

            {byCashier.length === 0 ? (
              <p className="px-4 py-8 text-center text-sm text-ink-400">
                Nobody has rung up a sale yet today.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Cashier</th>
                      <th data-numeric className="text-right">Sales</th>
                      <th data-numeric className="text-right">Taken</th>
                      <th data-numeric className="text-right">Average</th>
                      {canSeeProfit ? (
                        <th data-numeric className="text-right">Profit</th>
                      ) : null}
                      <th className="w-28">Share</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byCashier.map((row) => {
                      const member = staffById.get(row.cashierId);
                      const amount = row._sum.totalKobo ?? 0;
                      const count = row._count._all;
                      const share = revenueToday > 0 ? (amount / revenueToday) * 100 : 0;
                      return (
                        <tr key={row.cashierId} className="relative cursor-pointer hover:bg-navy-50">
                          <td>
                            {/* The link stretches over the whole row, so any part of it opens this cashier's day. */}
                            <Link
                              href={`/sales/cashier/${row.cashierId}`}
                              className="flex items-center gap-2 after:absolute after:inset-0 after:content-['']"
                              aria-label={`See everything ${member?.name ?? "this cashier"} sold today`}
                            >
                              <span className="grid size-7 shrink-0 place-items-center rounded-full bg-ink-100 text-[0.6875rem] font-bold text-ink-600">
                                {initials(member?.name ?? "?")}
                              </span>
                              <span className="truncate font-medium text-ink-900">
                                {/* A deleted staff account leaves its sales behind. */}
                                {member?.name ?? "Removed account"}
                              </span>
                            </Link>
                          </td>
                          <td data-numeric className="text-right">{count}</td>
                          <td data-numeric className="text-right font-semibold text-ink-950">
                            {formatNaira(amount)}
                          </td>
                          <td data-numeric className="text-right text-ink-600">
                            {count > 0 ? formatNaira(Math.round(amount / count)) : "—"}
                          </td>
                          {canSeeProfit ? (
                            <td data-numeric className="text-right text-ink-600">
                              {formatNaira(row._sum.profitKobo ?? 0)}
                            </td>
                          ) : null}
                          <td>
                            <span className="flex items-center justify-end gap-2">
                              <span className="h-1.5 w-12 overflow-hidden rounded-full bg-ink-100">
                                <span
                                  className="block h-full rounded-full bg-brand-500"
                                  style={{ width: `${Math.max(share, 2)}%` }}
                                />
                              </span>
                              <span className="tabular text-xs text-ink-500">
                                {Math.round(share)}%
                              </span>
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </RevealSection>
      ) : null}

      {/* ── Recent sales + best sellers ───────────────────────────────────── */}
      <RevealSection className="mb-5 grid gap-3 lg:grid-cols-2">
        <div className="card overflow-hidden">
          <div className="flex items-baseline justify-between gap-2 border-b border-hairline px-4 py-3">
            <h2 className="text-base font-bold text-ink-950">Latest sales</h2>
            {canSeeSales ? (
              <Link href="/sales" className="text-sm font-semibold text-navy-700 hover:underline">
                See all
              </Link>
            ) : null}
          </div>

          {recentSales.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-ink-400">
              No sales recorded yet.
            </p>
          ) : (
            <ul className="divide-y divide-ink-50">
              {recentSales.map((sale) => {
                const row = (
                  <span className="flex items-center gap-3 px-4 py-2.5">
                    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-ink-50">
                      <ReceiptText className="size-4 text-ink-400" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="tabular truncate text-sm font-semibold text-ink-900">
                          {sale.receiptNo}
                        </span>
                        {sale.status !== "COMPLETED" ? (
                          <span className="badge badge-bad">{sale.status.toLowerCase()}</span>
                        ) : null}
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-ink-500">
                        {formatTime(sale.soldAt, tz)} · {sale.cashier.name} ·{" "}
                        {PAYMENT_METHOD_LABELS[sale.paymentMethod as PaymentMethod] ??
                          sale.paymentMethod}
                      </span>
                    </span>
                    <span
                      className={`tabular shrink-0 text-sm font-bold ${
                        sale.status === "COMPLETED" ? "text-ink-950" : "text-ink-400 line-through"
                      }`}
                    >
                      {formatNaira(sale.totalKobo)}
                    </span>
                  </span>
                );
                return (
                  <li key={sale.id}>
                    {canSeeSales ? (
                      <Link href={`/sales/${sale.id}`} className="block hover:bg-ink-50">
                        {row}
                      </Link>
                    ) : (
                      row
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="card overflow-hidden">
          <div className="border-b border-hairline px-4 py-3">
            <h2 className="text-base font-bold text-ink-950">Today&apos;s best sellers</h2>
          </div>

          {topProducts.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-ink-400">
              Nothing sold yet today.
            </p>
          ) : (
            <ul className="divide-y divide-ink-50">
              {topProducts.map((row, index) => (
                <li key={row.productName} className="flex items-center gap-3 px-4 py-2.5">
                  <span
                    className={`grid size-7 shrink-0 place-items-center rounded-full text-xs font-bold ${
                      index === 0 ? "bg-navy-50 text-navy-700" : "bg-ink-50 text-ink-600"
                    }`}
                  >
                    {index === 0 ? <Trophy className="size-3.5" /> : index + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-ink-900">
                      {row.productName}
                    </span>
                    <span className="mt-1.5 flex items-center gap-2">
                      <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-ink-100">
                        <span
                          className={`block h-full rounded-full ${index === 0 ? "bg-navy-700" : "bg-navy-300"}`}
                          style={{
                            width: `${Math.max(
                              ((row._sum.lineTotalKobo ?? 0) / Math.max(topProducts[0]?._sum.lineTotalKobo ?? 1, 1)) * 100,
                              4,
                            )}%`,
                          }}
                        />
                      </span>
                      <span className="tabular shrink-0 text-xs text-ink-500">
                        {(row._sum.quantity ?? 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })} sold
                      </span>
                    </span>
                  </span>
                  <span className="tabular shrink-0 text-sm font-semibold text-ink-950">
                    {formatNairaCompact(row._sum.lineTotalKobo ?? 0)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </RevealSection>

      {/* ── Money owed and money out ──────────────────────────────────────── */}
      {canSeeDebt || canSeeExpenses ? (
        <RevealSection>
          <h2 className="mb-3 text-base font-bold text-ink-950">Money owed and money out</h2>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {canSeeDebt ? (
              <StatTile
                icon={UserRound}
                label="Owed to you"
                value={formatNaira(debtTotal)}
                note={`${debt._count._all} ${
                  debt._count._all === 1 ? "customer" : "customers"
                } on credit`}
                href="/customers?filter=debt"
                tone={debtTotal > 0 ? "warn" : "plain"}
              />
            ) : null}
            {canSeeExpenses ? (
              <StatTile
                icon={Wallet}
                label="Spent today"
                value={formatNaira(expensesToday)}
                note={`${todayExpenses._count._all} ${
                  todayExpenses._count._all === 1 ? "entry" : "entries"
                }`}
                href="/expenses"
              />
            ) : null}
            {canSeeProfit && canSeeExpenses ? (
              <StatTile
                icon={Coins}
                label="Net today"
                value={formatNaira(profitToday - expensesToday)}
                note="profit less expenses"
                tone={profitToday - expensesToday < 0 ? "bad" : "good"}
              />
            ) : null}
            {canSeeProducts ? (
              <StatTile
                icon={Package}
                label="Products"
                value={productCount.toLocaleString("en-NG")}
                note="active in the catalogue"
                href="/products"
              />
            ) : null}
          </div>
        </RevealSection>
      ) : null}
    </>
  );
}

/** "Chidi Okonkwo" → "CO". Two letters is all the circle fits. */
function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0]}${parts[parts.length - 1]![0]}`.toUpperCase();
}

/** The next round number at or above n, for the chart's top line: 4,180 → 5,000. */
function niceCeil(n: number): number {
  if (n <= 0) return 1;
  const mag = 10 ** Math.floor(Math.log10(n));
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (step * mag >= n) return step * mag;
  }
  return 10 * mag;
}
