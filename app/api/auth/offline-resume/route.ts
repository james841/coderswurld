import { NextResponse } from "next/server";
import { z } from "zod";

import { AppError, handle, readJson } from "@/lib/api";
import { startTenantSession } from "@/lib/auth";
import { clientIp, rateLimit } from "@/lib/rateLimit";
import { userForResume } from "@/lib/offlinePass";

/**
 * POST /api/auth/offline-resume
 *
 * Someone signed in to the till on this computer while the internet was off.
 * Now it is back: swap their offline pass for a normal session, so the till's
 * online work (sending sales, My sales, returns) happens as them, without
 * asking for the password again.
 *
 * Refused when the pass is no good any more: expired, the password was
 * changed or reset, the person was deactivated, or the business is not active.
 * The till then asks them to sign in normally.
 */
const Body = z.object({ pass: z.string().min(20).max(2000) });

export async function POST(request: Request) {
  return handle(async () => {
    const limit = rateLimit(`offline-resume:${clientIp(request)}`, { limit: 30, windowMs: 15 * 60_000 });
    if (!limit.ok) throw new AppError("Too many tries. Wait a few minutes and try again.", { status: 429 });

    const { pass } = Body.parse(await readJson(request));
    const user = await userForResume(pass);
    if (!user) {
      throw new AppError("Please sign in again.", { status: 401 });
    }
    await startTenantSession({
      userId: user.id,
      organizationId: user.organizationId,
      branchId: user.branchId ?? user.br,
    });
    return NextResponse.json({ ok: true });
  });
}
