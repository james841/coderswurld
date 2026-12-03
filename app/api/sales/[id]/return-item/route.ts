import { NextResponse } from "next/server";
import { z } from "zod";

import { AppError, handle, readJson } from "@/lib/api";
import { requireTenantApi } from "@/lib/auth";
import { pinnedBranch } from "@/lib/branchScope";
import { canReturnSale, returnSaleItem } from "@/lib/saleReturn";

/**
 * POST /api/sales/[id]/return-item: hand back some of one item on a
 * receipt. The units go back into stock and the receipt's totals come down.
 * Admins and managers only; a manager only for their own branch.
 */
const Schema = z.object({
  itemId: z.string().min(1).max(100),
  /** Single units (pieces) to return. */
  units: z.coerce.number().positive("Choose how many to return.").max(1_000_000),
  reason: z.string().trim().min(3, "Say why it is being returned.").max(300, "Keep the reason short."),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const session = await requireTenantApi();
    if (!canReturnSale(session.user)) {
      throw new AppError("Only an admin or a manager can return items.", { status: 403 });
    }
    const { id } = await params;
    const { itemId, units, reason } = Schema.parse(await readJson(request));
    const result = await returnSaleItem({
      organizationId: session.org.id,
      saleId: id,
      saleItemId: itemId,
      units,
      reason,
      user: { id: session.user.id, name: session.user.name },
      branchId: pinnedBranch(session)?.id ?? null,
    });
    return NextResponse.json({ ok: true, ...result });
  });
}
