import type { Prisma } from "@prisma/client";

import { AppError } from "./api";
import { prisma } from "./db";
import { applyMovement } from "./stock";

/**
 * Returning a receipt: the goods on it go back on the shelf and the sale stops
 * counting as a sale.
 *
 * Used when a cashier printed a receipt by mistake, or a customer handed the
 * goods back before leaving. Only admins and managers may do it (see
 * canReturnSale). Everything happens in one transaction:
 *   1. Every item goes back into stock at the branch that sold it, as a RETURN
 *      movement carrying the receipt number and the person's name.
 *   2. If the sale was put to a customer, their debt, spend and visit count are
 *      taken back (never below zero).
 *   3. The sale is marked VOIDED ("Returned") with the reason, who did it and
 *      when. It drops out of every sales total and out of the cashier's own
 *      sales list. Admins can still find it, marked Returned.
 */

/** Roles allowed to return a receipt. */
const RETURN_ROLES = new Set(["MAIN_ADMIN", "SUB_ADMIN", "MANAGER"]);

export function canReturnSale(user: { role: string } | null | undefined): boolean {
  return Boolean(user && RETURN_ROLES.has(user.role));
}

export interface ReturnedSale {
  id: string;
  receiptNo: string;
  localId: string | null;
  voidedAt: string;
  voidedByName: string;
  items: number;
}

export async function returnSale(opts: {
  organizationId: string;
  where: { id: string } | { localId: string };
  reason: string;
  user: { id: string; name: string };
  /** A manager is held to their own branch. */
  branchId?: string | null;
}): Promise<ReturnedSale> {
  const where: Prisma.SaleWhereInput = {
    organizationId: opts.organizationId,
    ...opts.where,
    ...(opts.branchId ? { branchId: opts.branchId } : {}),
  };
  const sale = await prisma.sale.findFirst({
    where,
    select: {
      id: true,
      receiptNo: true,
      localId: true,
      branchId: true,
      status: true,
      customerId: true,
      totalKobo: true,
      balanceKobo: true,
      items: { select: { productId: true, quantity: true, unitCostKobo: true } },
    },
  });

  if (!sale) {
    throw new AppError("That receipt wasn't found. If it was sold offline, wait for the till to send it, then try again.", {
      status: 404,
    });
  }
  if (sale.status !== "COMPLETED") {
    throw new AppError("This receipt has already been returned.", { status: 409 });
  }

  const now = new Date();
  await prisma.$transaction(async (tx) => {
    // One movement per product, even if it was on the receipt twice.
    const perProduct = new Map<string, { qty: number; cost: number }>();
    for (const item of sale.items) {
      if (!item.productId) continue; // product deleted since: no shelf to put it on
      const seen = perProduct.get(item.productId);
      if (seen) seen.qty = Math.round((seen.qty + item.quantity) * 1000) / 1000;
      else perProduct.set(item.productId, { qty: item.quantity, cost: item.unitCostKobo });
    }
    for (const [productId, { qty, cost }] of perProduct) {
      await applyMovement(
        tx,
        {
          organizationId: opts.organizationId,
          branchId: sale.branchId,
          productId,
          quantity: qty,
          type: "RETURN",
          unitCostKobo: cost,
          referenceType: "SALE_VOID",
          referenceId: sale.receiptNo,
          reason: opts.reason,
          userId: opts.user.id,
        },
        // Putting stock back can't go below zero; an earlier oversell may have
        // left it negative, which must not block the return.
        { allowNegative: true },
      );
    }

    if (sale.customerId) {
      const customer = await tx.customer.findUnique({
        where: { id: sale.customerId },
        select: { balanceKobo: true, totalSpentKobo: true, purchaseCount: true },
      });
      if (customer) {
        await tx.customer.update({
          where: { id: sale.customerId },
          data: {
            balanceKobo: Math.max(0, customer.balanceKobo - sale.balanceKobo),
            totalSpentKobo: Math.max(0, customer.totalSpentKobo - sale.totalKobo),
            purchaseCount: Math.max(0, customer.purchaseCount - 1),
          },
        });
      }
    }

    // Guarded on status so two people returning at once can't both succeed.
    const done = await tx.sale.updateMany({
      where: { id: sale.id, status: "COMPLETED" },
      data: {
        status: "VOIDED",
        voidedReason: opts.reason,
        voidedAt: now,
        voidedById: opts.user.id,
        voidedByName: opts.user.name,
      },
    });
    if (done.count !== 1) throw new AppError("This receipt has already been returned.", { status: 409 });
  });

  return {
    id: sale.id,
    receiptNo: sale.receiptNo,
    localId: sale.localId,
    voidedAt: now.toISOString(),
    voidedByName: opts.user.name,
    items: sale.items.length,
  };
}
