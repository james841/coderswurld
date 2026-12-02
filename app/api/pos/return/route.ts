import { NextResponse } from "next/server";
import { z } from "zod";

import { AppError, handle, readJson } from "@/lib/api";
import { requireTenantApi } from "@/lib/auth";
import { pinnedBranch } from "@/lib/branchScope";
import { canReturnSale, returnSale } from "@/lib/saleReturn";

/**
 * POST /api/pos/return: return a receipt from the till's "My sales".
 * The till knows each sale by its own local id, so that is what it sends.
 * Admins and managers only. Needs the internet: stock and totals live on the
 * server, so a return can't be saved offline.
 */
const Schema = z.object({
  localId: z.string().min(1).max(100),
  reason: z.string().trim().min(3, "Say why it is being returned.").max(300, "Keep the reason short."),
});

export async function POST(request: Request) {
  return handle(async () => {
    const session = await requireTenantApi();
    if (!canReturnSale(session.user)) {
      throw new AppError("Only an admin or a manager can return a receipt.", { status: 403 });
    }
    const { localId, reason } = Schema.parse(await readJson(request));
    const result = await returnSale({
      organizationId: session.org.id,
      where: { localId },
      reason,
      user: { id: session.user.id, name: session.user.name },
      branchId: pinnedBranch(session)?.id ?? null,
    });
    return NextResponse.json({ ok: true, returned: result });
  });
}
