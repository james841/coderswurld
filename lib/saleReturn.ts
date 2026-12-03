import type { Prisma } from "@prisma/client";

import { AppError } from "./api";
import { prisma } from "./db";
import { itemRefund, returnLabel } from "./returnReasons";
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
      subtotalKobo: true,
      balanceKobo: true,
      soldAt: true,
      cashierId: true,
      cashier: { select: { name: true } },
      items: {
        select: {
          id: true,
          productId: true,
          productName: true,
          unit: true,
          quantity: true,
          unitCostKobo: true,
          lineTotalKobo: true,
          sellUnit: true,
          sellSize: true,
          sellName: true,
        },
      },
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

    // One line per item in the returns log, so the Returns page shows it all.
    const factor = sale.subtotalKobo > 0 ? sale.totalKobo / sale.subtotalKobo : 1;
    const lines = sale.items.filter((i) => i.quantity > 0);
    if (lines.length) {
      await tx.saleReturn.createMany({
        data: lines.map((i) => ({
          organizationId: opts.organizationId,
          branchId: sale.branchId,
          saleId: sale.id,
          receiptNo: sale.receiptNo,
          saleItemId: i.id,
          productId: i.productId,
          productName: i.productName,
          unit: i.unit,
          quantity: i.quantity,
          label: returnLabel(i, i.quantity),
          refundKobo: Math.round(i.lineTotalKobo * factor),
          reason: opts.reason,
          kind: "WHOLE",
          cashierId: sale.cashierId,
          cashierName: sale.cashier.name,
          userId: opts.user.id,
          userName: opts.user.name,
          soldAt: sale.soldAt,
        })),
      });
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
        lastReturnAt: now,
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

/**
 * Return some of one item from a receipt: e.g. 1 of the 3 tins of milk.
 *
 * The units go back into stock, and the receipt's totals come down by that
 * item's share (with its part of any discount and VAT), so every report,
 * the dashboard and the cashier's sales stay right. If the customer still
 * owed on the receipt, the debt goes down first; anything above that is
 * money handed back. Returning the last item left on a receipt marks the
 * whole receipt Returned. Every return is logged in SaleReturn.
 */
export async function returnSaleItem(opts: {
  organizationId: string;
  saleId: string;
  saleItemId: string;
  /** Single units to return. */
  units: number;
  reason: string;
  user: { id: string; name: string };
  branchId?: string | null;
}): Promise<{ refundKobo: number; label: string; receiptNo: string; wholeReceipt: boolean }> {
  const units = Math.round(opts.units * 1000) / 1000;
  if (!(units > 0)) throw new AppError("Choose how many to return.", { status: 400 });

  return prisma.$transaction(async (tx) => {
    const sale = await tx.sale.findFirst({
      where: {
        id: opts.saleId,
        organizationId: opts.organizationId,
        ...(opts.branchId ? { branchId: opts.branchId } : {}),
      },
      select: {
        id: true,
        receiptNo: true,
        status: true,
        branchId: true,
        customerId: true,
        soldAt: true,
        cashierId: true,
        cashier: { select: { name: true } },
        subtotalKobo: true,
        discountKobo: true,
        taxKobo: true,
        totalKobo: true,
        profitKobo: true,
        paidKobo: true,
        balanceKobo: true,
        paymentBreakdown: true,
        items: {
          select: {
            id: true,
            productId: true,
            productName: true,
            unit: true,
            quantity: true,
            discountKobo: true,
            unitCostKobo: true,
            lineTotalKobo: true,
            lineProfitKobo: true,
            sellUnit: true,
            sellQty: true,
            sellSize: true,
            sellName: true,
            returnedQty: true,
          },
        },
      },
    });
    if (!sale) throw new AppError("That receipt wasn't found.", { status: 404 });
    if (sale.status !== "COMPLETED") throw new AppError("This receipt has already been returned.", { status: 409 });
    const item = sale.items.find((i) => i.id === opts.saleItemId);
    if (!item) throw new AppError("That item isn't on this receipt.", { status: 404 });
    if (units > item.quantity + 1e-9) {
      throw new AppError(
        item.quantity <= 0
          ? `All of the ${item.productName} on this receipt has already been returned.`
          : `Only ${Math.round(item.quantity * 1000) / 1000} ${item.unit} of ${item.productName} is left on this receipt to return.`,
        { status: 409 },
      );
    }

    const lineDiscountsKobo = sale.items.reduce((n, i) => n + i.discountKobo, 0);
    const r = itemRefund({ ...sale, lineDiscountsKobo }, item, units);
    const label = returnLabel(item, units);
    const now = new Date();

    // 1. Back on the shelf.
    if (item.productId) {
      await applyMovement(
        tx,
        {
          organizationId: opts.organizationId,
          branchId: sale.branchId,
          productId: item.productId,
          quantity: units,
          type: "RETURN",
          unitCostKobo: item.unitCostKobo,
          referenceType: "SALE_RETURN",
          referenceId: sale.receiptNo,
          reason: `${label} returned: ${opts.reason}`,
          userId: opts.user.id,
        },
        { allowNegative: true },
      );
    }

    // 2. The line keeps what the customer kept.
    const leftUnits = Math.round((item.quantity - units) * 1000) / 1000;
    await tx.saleItem.update({
      where: { id: item.id },
      data: {
        quantity: leftUnits,
        sellQty: item.sellQty > 0 ? Math.round((leftUnits / Math.max(1, item.sellSize)) * 1000) / 1000 : 0,
        lineTotalKobo: item.lineTotalKobo - r.lineNet,
        discountKobo: Math.max(0, item.discountKobo - r.lineDiscPart),
        lineProfitKobo: item.lineProfitKobo - (r.lineNet - r.costPart),
        returnedQty: Math.round((item.returnedQty + units) * 1000) / 1000,
      },
    });

    // 3. The money: debt first, then cash handed back.
    const fromDebt = Math.min(sale.balanceKobo, r.refundKobo);
    const handedBack = r.refundKobo - fromDebt;
    let breakdown = sale.paymentBreakdown;
    if (breakdown && handedBack > 0) {
      try {
        const parts = JSON.parse(breakdown) as { method: string; amountKobo: number }[];
        let left = handedBack;
        const order = [...parts].sort((a, b) => (a.method === "CASH" ? -1 : b.method === "CASH" ? 1 : 0));
        for (const p of order) {
          const take = Math.min(p.amountKobo, left);
          p.amountKobo -= take;
          left -= take;
          if (left <= 0) break;
        }
        breakdown = JSON.stringify(parts.filter((p) => p.amountKobo > 0));
      } catch {
        // Unreadable breakdown: leave it as it was.
      }
    }
    const nothingLeft = sale.items.every((i) => (i.id === item.id ? leftUnits : i.quantity) <= 0);
    await tx.sale.update({
      where: { id: sale.id },
      data: {
        subtotalKobo: sale.subtotalKobo - r.lineNet,
        discountKobo: Math.max(0, sale.discountKobo - r.orderDiscPart - r.lineDiscPart),
        taxKobo: Math.max(0, sale.taxKobo - r.taxPart),
        totalKobo: Math.max(0, sale.totalKobo - r.refundKobo),
        profitKobo: sale.profitKobo - r.profitPart,
        paidKobo: Math.max(0, sale.paidKobo - handedBack),
        balanceKobo: sale.balanceKobo - fromDebt,
        paymentBreakdown: breakdown,
        returnedKobo: { increment: r.refundKobo },
        lastReturnAt: now,
        // Nothing left on it: the whole receipt counts as returned.
        ...(nothingLeft
          ? {
              status: "VOIDED",
              voidedReason: opts.reason,
              voidedAt: now,
              voidedById: opts.user.id,
              voidedByName: opts.user.name,
            }
          : {}),
      },
    });

    if (sale.customerId) {
      const customer = await tx.customer.findUnique({
        where: { id: sale.customerId },
        select: { balanceKobo: true, totalSpentKobo: true },
      });
      if (customer) {
        await tx.customer.update({
          where: { id: sale.customerId },
          data: {
            balanceKobo: Math.max(0, customer.balanceKobo - fromDebt),
            totalSpentKobo: Math.max(0, customer.totalSpentKobo - r.refundKobo),
          },
        });
      }
    }

    // 4. The log.
    await tx.saleReturn.create({
      data: {
        organizationId: opts.organizationId,
        branchId: sale.branchId,
        saleId: sale.id,
        receiptNo: sale.receiptNo,
        saleItemId: item.id,
        productId: item.productId,
        productName: item.productName,
        unit: item.unit,
        quantity: units,
        label,
        refundKobo: r.refundKobo,
        reason: opts.reason,
        kind: "ITEM",
        cashierId: sale.cashierId,
        cashierName: sale.cashier.name,
        userId: opts.user.id,
        userName: opts.user.name,
        soldAt: sale.soldAt,
      },
    });

    return { refundKobo: r.refundKobo, label, receiptNo: sale.receiptNo, wholeReceipt: nothingLeft };
  });
}
