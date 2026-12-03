import { requireTenant } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { hasPermission } from "@/lib/permissions";
import { PERMISSIONS } from "@/lib/constants";
import { dayRange, isoDateInZone } from "@/lib/dates";
import { anchorOf, parsePeriod } from "@/lib/period";
import { PeriodPicker } from "@/components/ui/PeriodPicker";

import Link from "next/link";
import { Undo2 } from "lucide-react";

import { canReturnSale } from "@/lib/saleReturn";
import { PageHeader } from "@/components/ui/PageHeader";
import { NoAccess } from "@/components/ui/NoAccess";
import { SalesClient, type SaleListRow } from "./SalesClient";

/**
 * Sales — the day's takings, one receipt per row.
 *
 * A shop's first question every evening is "how did we do today, and who sold
 * what?", so the page opens on today and pages back a day at a time. The server
 * resolves which day, pulls that day's receipts and hands them down finished —
 * the client only filters, searches and totals what it was given.
 *
 * WHOSE SALES YOU SEE
 * -------------------
 * A cashier with plain `sales.view` sees only the receipts they rang up; the
 * query is scoped to them before it leaves the server, not hidden afterwards.
 * `sales.view_all` lifts that scope — the manager sees the whole floor and can
 * filter by cashier. The distinction is enforced here, so a crafted request can
 * never widen it.
 */
export const dynamic = "force-dynamic";
export const metadata = { title: "Sales" };

const TAKE = 1000;

export default async function SalesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireTenant();
  const { org, user } = session;

  if (!hasPermission(user, PERMISSIONS.SALES_VIEW)) {
    return <NoAccess what="sales" />;
  }

  const canViewAll = hasPermission(user, PERMISSIONS.SALES_VIEW_ALL);
  const canSell = hasPermission(user, PERMISSIONS.POS_SELL);

  const params = await searchParams;
  // One day, a month or any range (see lib/period). Today if nothing's given.
  const todayKey = isoDateInZone(new Date(), org.timezone);
  const period = parsePeriod(params, todayKey);
  const start = dayRange(anchorOf(period.from), org.timezone).start;
  const end = dayRange(anchorOf(period.to), org.timezone).end;

  // Own sales only, unless the user may see the whole floor.
  // A cashier's own list leaves out receipts a manager returned: those goods
  // went back on the shelf and the sale no longer counts.
  const scope = canViewAll ? {} : { cashierId: user.id, status: "COMPLETED" };
  const where = {
    organizationId: org.id,
    soldAt: { gte: start, lt: end },
    ...scope,
  };

  const [rows, totalCount, sums] = await Promise.all([
    prisma.sale.findMany({
      where,
      orderBy: { soldAt: "desc" },
      take: TAKE,
      select: {
        id: true,
        receiptNo: true,
        soldAt: true,
        totalKobo: true,
        paidKobo: true,
        balanceKobo: true,
        changeKobo: true,
        paymentMethod: true,
        priceMode: true,
        status: true,
        cashier: { select: { id: true, name: true } },
        customer: { select: { name: true } },
        _count: { select: { items: true } },
      },
    }),
    prisma.sale.count({ where }),
    // The period's totals from the database, so a month with more sales than
    // the list shows still adds up correctly.
    prisma.sale.aggregate({
      where: { ...where, status: "COMPLETED" },
      _sum: { paidKobo: true, balanceKobo: true, totalKobo: true },
      _count: { _all: true },
    }),
  ]);

  const list: SaleListRow[] = rows.map((s) => ({
    id: s.id,
    receiptNo: s.receiptNo,
    soldAt: s.soldAt.toISOString(),
    totalKobo: s.totalKobo,
    paidKobo: s.paidKobo,
    balanceKobo: s.balanceKobo,
    changeKobo: s.changeKobo,
    paymentMethod: s.paymentMethod,
    priceMode: s.priceMode,
    status: s.status,
    cashierId: s.cashier.id,
    cashierName: s.cashier.name,
    customerName: s.customer?.name ?? null,
    itemCount: s._count.items,
  }));

  return (
    <>
      <PageHeader
        title="Sales"
        subtitle="Every receipt rung up at the till"
        action={
          canReturnSale(user) ? (
            <Link href="/sales/returns" className="btn btn-outline">
              <Undo2 className="size-4" />
              Return an item
            </Link>
          ) : undefined
        }
      />
      <SalesClient
        initial={list}
        canViewAll={canViewAll}
        canSell={canSell}
        timezone={org.timezone}
        picker={<PeriodPicker base="/sales" period={period} />}
        multiDay={!period.singleDay}
        serverTotals={{
          takingsKobo: sums._sum.paidKobo ?? 0,
          creditKobo: sums._sum.balanceKobo ?? 0,
          grossKobo: sums._sum.totalKobo ?? 0,
          salesCount: sums._count._all,
        }}
        truncated={totalCount > TAKE}
        totalCount={totalCount}
      />
    </>
  );
}
