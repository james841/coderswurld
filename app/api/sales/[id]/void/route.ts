import { NextResponse } from "next/server";
import { z } from "zod";

import { AppError, handle, readJson } from "@/lib/api";
import { requireTenantApi } from "@/lib/auth";
import { pinnedBranch } from "@/lib/branchScope";
import { canReturnSale, returnSale } from "@/lib/saleReturn";

/**
 * POST /api/sales/[id]/void: return a receipt from the back office.
 * The goods go back into stock and the sale stops counting. Admins and
 * managers only; a manager only for their own branch. See lib/saleReturn.ts.
 */
const Schema = z.object({
  reason: z.string().trim().min(3, "Say why it is being returned.").max(300, "Keep the reason short."),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const session = await requireTenantApi();
    if (!canReturnSale(session.user)) {
      throw new AppError("Only an admin or a manager can return a receipt.", { status: 403 });
    }
    const { id } = await params;
    const { reason } = Schema.parse(await readJson(request));
    const result = await returnSale({
      organizationId: session.org.id,
      where: { id },
      reason,
      user: { id: session.user.id, name: session.user.name },
      branchId: pinnedBranch(session)?.id ?? null,
    });
    return NextResponse.json({ ok: true, returned: result });
  });
}
