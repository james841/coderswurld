import { unitSizes } from "@/lib/stockUnits";
import { Boxes, History } from "lucide-react";
import Link from "next/link";

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { requireTenant } from "@/lib/auth";
import { hasPermission } from "@/lib/permissions";
import { PERMISSIONS, SEES_ALL_DEPARTMENTS } from "@/lib/constants";

import { PageHeader } from "@/components/ui/PageHeader";
import { NoAccess } from "@/components/ui/NoAccess";
import { EmptyState } from "@/components/ui/EmptyState";
import { pinnedBranch } from "@/lib/branchScope";
import { ExportStockButton } from "./ExportStockButton";
import { StockClient, type StockRow } from "./StockClient";

/**
 * Stock levels — what's on the shelf, right now, at one branch.
 *
 * The whole active catalogue and its on-hand figures come down in a single lean
 * query (identity, min level, quantity — no prices, no images), so the client can
 * search and triage low/out stock the instant the page paints, with no second
 * request and no scrolling-loads. That lean shape is deliberate: this screen is
 * about counts, not money, and a mini-mart's thousand SKUs stay a small payload
 * when every row is five short columns.
 *
 * Adjustments move stock but never the catalogue, so there's no version to bump
 * here — see the stock ledger in lib/stock.
 */
export const dynamic = "force-dynamic";
export const metadata = { title: "Stock" };

/** Rows sent to the page at once. A small shop gets all of them (instant search). */
const MAX_ROWS = 2000;

export default async function StockPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireTenant();
  const { org, user, branch } = session;

  if (!hasPermission(user, PERMISSIONS.STOCK_VIEW)) {
    return <NoAccess what="stock levels" />;
  }

  const canSeeChanges =
    hasPermission(user, PERMISSIONS.STOCK_ADJUST) || hasPermission(user, PERMISSIONS.REPORTS_VIEW);

  const params = await searchParams;
  const filterParam = typeof params.filter === "string" ? params.filter : undefined;
  const initialFilter: "all" | "low" | "out" =
    filterParam === "low" || filterParam === "out" ? filterParam : "all";

  const branches = await prisma.branch.findMany({
    where: { organizationId: org.id, isActive: true },
    orderBy: [{ isMain: "desc" }, { name: "asc" }],
    select: { id: true, name: true, code: true, isMain: true },
  });

  // Resolve a concrete branch — adjustments can't target "all branches". A branch
  // the session is pinned to wins; an org-wide admin lands on main and can switch.
  const requested = typeof params.branch === "string" ? params.branch : undefined;
  const selectedBranchId =
    (requested && branches.some((b) => b.id === requested) ? requested : undefined) ??
    branch?.id ??
    branches.find((b) => b.isMain)?.id ??
    branches[0]?.id ??
    "";

  const deptWhere = user.department ? { department: user.department } : {};
  const select = {
    id: true,
    name: true,
    sku: true,
    unit: true,
    minStock: true,
    trackExpiry: true,
    expiryDate: true,
    packQty: true,
    rollQty: true,
    cartonQty: true,
    extraUnits: true,
    stockLevels: {
      where: { branchId: selectedBranchId },
      select: { quantity: true, lastCountedAt: true },
    },
  } as const;

  // Up to MAX_ROWS products: everything comes down and search is instant in
  // the browser. A big shop (say 200,000 products) instead searches and
  // filters on the server, and only the matching rows come down.
  const totalActive = selectedBranchId
    ? await prisma.product.count({ where: { organizationId: org.id, isActive: true, ...deptWhere } })
    : 0;
  const serverMode = totalActive > MAX_ROWS;
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 80) : "";

  let serverCounts: { all: number; low: number; out: number } | null = null;
  let products: Prisma.ProductGetPayload<{ select: typeof select }>[] = [];

  if (selectedBranchId && !serverMode) {
    products = await prisma.product.findMany({
      where: { organizationId: org.id, isActive: true, ...deptWhere },
      orderBy: { name: "asc" },
      take: MAX_ROWS,
      select,
    });
  } else if (selectedBranchId) {
    const dept = user.department ? Prisma.sql`AND p.department = ${user.department}` : Prisma.empty;
    const like = q.replace(/[\\%_]/g, (c) => "\\" + c);
    const status =
      initialFilter === "out"
        ? Prisma.sql`AND COALESCE(s.quantity, 0) <= 0`
        : initialFilter === "low"
          ? Prisma.sql`AND s.quantity > 0 AND p."minStock" > 0 AND s.quantity <= p."minStock"`
          : Prisma.empty;
    const search = q
      ? Prisma.sql`AND (p.name ILIKE ${"%" + like + "%"} OR p.sku ILIKE ${like + "%"} OR p.barcode LIKE ${like + "%"})`
      : Prisma.empty;
    const [ids, countRows] = await Promise.all([
      prisma.$queryRaw<{ id: string }[]>`
        SELECT p.id FROM "Product" p
        LEFT JOIN "StockLevel" s ON s."productId" = p.id AND s."branchId" = ${selectedBranchId}
        WHERE p."organizationId" = ${org.id} AND p."isActive" = true ${dept} ${status} ${search}
        ORDER BY p.name LIMIT ${MAX_ROWS}`,
      prisma.$queryRaw<{ all: bigint; low: bigint; out: bigint }[]>`
        SELECT count(*) AS all,
               count(*) FILTER (WHERE COALESCE(s.quantity, 0) <= 0) AS out,
               count(*) FILTER (WHERE s.quantity > 0 AND p."minStock" > 0 AND s.quantity <= p."minStock") AS low
        FROM "Product" p
        LEFT JOIN "StockLevel" s ON s."productId" = p.id AND s."branchId" = ${selectedBranchId}
        WHERE p."organizationId" = ${org.id} AND p."isActive" = true ${dept}`,
    ]);
    serverCounts = {
      all: Number(countRows[0]?.all ?? 0),
      low: Number(countRows[0]?.low ?? 0),
      out: Number(countRows[0]?.out ?? 0),
    };
    products = await prisma.product.findMany({
      where: { id: { in: ids.map((r) => r.id) } },
      orderBy: { name: "asc" },
      select,
    });
  }

  // The last hand-made change for each product shown: who, and when.
  const lastChanges = products.length
    ? await prisma.$queryRaw<{ productId: string; at: Date; name: string | null }[]>`
        SELECT DISTINCT ON (m."productId") m."productId", m."createdAt" AS at, u.name
        FROM "StockMovement" m
        LEFT JOIN "User" u ON u.id = m."userId"
        WHERE m."organizationId" = ${org.id} AND m."branchId" = ${selectedBranchId}
          AND m.type::text IN ('RECOUNT', 'ADJUSTMENT', 'DAMAGE', 'EXPIRED', 'OPENING', 'RETURN')
          AND m."productId" IN (${Prisma.join(products.map((p) => p.id))})
        ORDER BY m."productId", m."createdAt" DESC`
    : [];
  const lastBy = new Map(lastChanges.map((c) => [c.productId, c]));

  const rows: StockRow[] = products.map((p) => {
    const level = p.stockLevels[0];
    const last = lastBy.get(p.id);
    return {
      productId: p.id,
      name: p.name,
      sku: p.sku,
      unit: p.unit,
      quantity: level?.quantity ?? 0,
      minStock: p.minStock,
      trackExpiry: p.trackExpiry,
      expiryDate: p.expiryDate ? p.expiryDate.toISOString() : null,
      lastCountedAt: level?.lastCountedAt ? level.lastCountedAt.toISOString() : null,
      lastChange: last ? { at: last.at.toISOString(), by: last.name ?? "Account removed" } : null,
      sizes: unitSizes(p),
    };
  });

  const selectedBranch = branches.find((b) => b.id === selectedBranchId) ?? null;
  const canExport = (SEES_ALL_DEPARTMENTS as readonly string[]).includes(user.role);
  // Categories that actually have products, and which counters they sit under,
  // so the download menu only offers choices that give a non-empty record.
  const exportCategories = canExport
    ? await prisma.product
        .groupBy({
          by: ["categoryId", "department"],
          where: { organizationId: org.id, isActive: true, categoryId: { not: null } },
        })
        .then(async (pairs) => {
          const cats = await prisma.category.findMany({
            where: { organizationId: org.id, id: { in: [...new Set(pairs.map((p) => p.categoryId!))] } },
            orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
            select: { id: true, name: true },
          });
          return cats.map((c) => ({
            ...c,
            departments: pairs.filter((p) => p.categoryId === c.id).map((p) => p.department),
          }));
        })
    : [];
  const departmentsEnabled = canExport
    ? Boolean(
        (await prisma.orgSettings.findUnique({ where: { organizationId: org.id }, select: { departmentsEnabled: true } }))
          ?.departmentsEnabled,
      )
    : false;
  const multiBranch = branches.length > 1;

  return (
    <>
      <PageHeader
        title="Stock"
        subtitle={
          multiBranch && selectedBranch
            ? `On hand at ${selectedBranch.name}`
            : "What's on hand across your products"
        }
        action={
          <div className="flex flex-wrap gap-2">
            {canSeeChanges ? (
              <Link href="/stock/changes" className="btn btn-outline">
                <History className="size-4" />
                Stock changes
              </Link>
            ) : null}
            {canExport && (rows.length > 0 || serverMode) ? (
              <ExportStockButton
                departmentsEnabled={departmentsEnabled}
                branches={branches.map((b) => ({ id: b.id, name: b.name }))}
                selectedBranchId={selectedBranchId}
                pinnedBranch={Boolean(pinnedBranch(session))}
                categories={exportCategories}
              />
            ) : null}
          </div>
        }
      />

      {rows.length === 0 && !serverMode ? (
        <EmptyState
          icon={Boxes}
          title="Nothing to count yet"
          body="Once you've added products and recorded some stock, their on-hand levels show up here — and you can recount or adjust them any time."
          action={
            <Link href="/products/add" className="btn btn-primary">
              Add a product
            </Link>
          }
        />
      ) : (
        <StockClient
          rows={rows}
          branches={branches.map((b) => ({ id: b.id, name: b.name, code: b.code }))}
          selectedBranchId={selectedBranchId}
          multiBranch={multiBranch}
          initialFilter={initialFilter}
          canAdjust={hasPermission(user, PERMISSIONS.STOCK_ADJUST)}
          // Counting in rolls, packs and cartons is for admins, managers and storekeepers.
          unitEntry={user.role !== "CASHIER"}
          timezone={org.timezone}
          truncated={rows.length >= MAX_ROWS}
          serverMode={serverMode ? { counts: serverCounts!, query: q } : null}
        />
      )}
    </>
  );
}
