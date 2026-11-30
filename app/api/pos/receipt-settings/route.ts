import { NextResponse } from "next/server";

import { handle } from "@/lib/api";
import { requireTenantApi } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { parseReceiptDesign, toReceiptWidth } from "@/lib/receiptDesign";

/**
 * GET /api/pos/receipt-settings: how receipts look right now.
 *
 * A till stays open all day, so the receipt settings it loaded in the morning
 * go stale when a manager changes the design at noon. The till asks for these
 * every few minutes and when it comes back into view, so the next receipt uses
 * the new design without anyone reloading the page.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  return handle(async () => {
    const session = await requireTenantApi();
    const [settings, org] = await Promise.all([
      prisma.orgSettings.findUnique({
        where: { organizationId: session.org.id },
        select: {
          receiptWidth: true,
          receiptHeader: true,
          receiptFooter: true,
          receiptShowLogo: true,
          receiptShowCashier: true,
          receiptAutoPrint: true,
          receiptDesign: true,
        },
      }),
      prisma.organization.findUnique({ where: { id: session.org.id }, select: { logoUrl: true } }),
    ]);
    return NextResponse.json(
      {
        receiptWidth: toReceiptWidth(settings?.receiptWidth),
        receiptHeader: settings?.receiptHeader ?? null,
        receiptFooter: settings?.receiptFooter ?? "Thank you for your patronage!",
        receiptShowLogo: settings?.receiptShowLogo ?? false,
        receiptShowCashier: settings?.receiptShowCashier ?? true,
        receiptAutoPrint: settings?.receiptAutoPrint ?? false,
        receiptDesign: parseReceiptDesign(settings?.receiptDesign),
        logoUrl: org?.logoUrl ?? null,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  });
}
