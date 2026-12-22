import { NextResponse } from "next/server";
import { z } from "zod";

import { handle, readJson } from "@/lib/api";
import { requireTenantApi } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/constants";
import { prisma } from "@/lib/db";
import { hasPermission, requirePermission } from "@/lib/permissions";
import { PENDING_PRICE_MS } from "@/lib/priceChanges";

/**
 * "Done: the new price is on the shelf." Ticks off the dashboard's waiting
 * price changes, for one product, a few, or all of them at once.
 *
 * Nothing is deleted. The change stays in the price history with who ticked
 * it off and when; it just stops showing on the dashboard.
 *
 * Someone who can't see cost prices never sees cost changes on the dashboard,
 * so they can't tick those off either: those wait for someone who can.
 */
const Schema = z.union([
  z.object({ productIds: z.array(z.string().trim().min(1).max(40)).min(1).max(500) }),
  z.object({ all: z.literal(true) }),
]);

export async function POST(request: Request) {
  return handle(async () => {
    const session = await requireTenantApi();
    requirePermission(session.user, PERMISSIONS.PRODUCTS_VIEW);
    const body = Schema.parse(await readJson(request));

    const showCost = hasPermission(session.user, PERMISSIONS.PRODUCTS_COST_VIEW);
    const result = await prisma.priceChange.updateMany({
      where: {
        organizationId: session.org.id,
        confirmedAt: null,
        createdAt: { gte: new Date(Date.now() - PENDING_PRICE_MS) },
        ...("productIds" in body ? { productId: { in: body.productIds } } : {}),
        ...(showCost ? {} : { kind: { not: "COST" } }),
      },
      data: { confirmedAt: new Date(), confirmedByName: session.user.name ?? null },
    });

    return NextResponse.json({ confirmed: result.count });
  });
}
