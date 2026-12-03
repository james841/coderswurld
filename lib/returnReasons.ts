import { sellUnitName } from "./pos";

/** Quick reasons offered when a receipt is returned. */
export const RETURN_REASONS = [
  "Printed by mistake",
  "Customer returned the goods",
  "Wrong items rung up",
  "Customer didn't pay",
] as const;

/** Quick reasons for handing back a single item. */
export const ITEM_RETURN_REASONS = [
  "Customer returned it",
  "Rung up by mistake",
  "Damaged",
  "Wrong product",
  "Expired",
] as const;

/** "2 bags (10 pcs)", "3 pcs". */
export function returnLabel(
  item: { unit: string; sellUnit: string; sellSize: number; sellName: string | null },
  units: number,
): string {
  const round = (n: number) => Math.round(n * 1000) / 1000;
  if (item.sellUnit === "UNIT" || item.sellSize <= 1) return `${round(units)} ${item.unit}`;
  const lots = round(units / item.sellSize);
  const name = sellUnitName(item.sellUnit, lots, item.sellName);
  return Number.isInteger(lots) && name
    ? `${lots} ${name} (${round(units)} ${item.unit})`
    : `${round(units)} ${item.unit}`;
}

/**
 * The money one item's return gives back, and what comes off each total.
 * Mirrors how the till worked the sale out: the line's share of the order
 * discount and of VAT go with it, so totals stay exactly right.
 */
export function itemRefund(
  sale: { subtotalKobo: number; discountKobo: number; taxKobo: number; totalKobo: number; lineDiscountsKobo: number },
  item: { quantity: number; lineTotalKobo: number; discountKobo: number; unitCostKobo: number },
  units: number,
) {
  const f = item.quantity > 0 ? Math.min(1, units / item.quantity) : 0;
  const lineNet = Math.round(item.lineTotalKobo * f);
  const share = sale.subtotalKobo > 0 ? lineNet / sale.subtotalKobo : 0;
  const orderDiscount = Math.max(0, sale.discountKobo - sale.lineDiscountsKobo);
  const orderDiscPart = Math.round(orderDiscount * share);
  const taxPart = Math.round(sale.taxKobo * share);
  // Last item out: give back exactly what is left, so nothing is lost to rounding.
  const lastOfSale = Math.abs(lineNet - sale.subtotalKobo) < 1;
  const refundKobo = lastOfSale ? sale.totalKobo : Math.min(sale.totalKobo, Math.round(lineNet * (sale.totalKobo / (sale.subtotalKobo || 1))));
  const lineDiscPart = Math.round(item.discountKobo * f);
  const costPart = Math.round(item.unitCostKobo * units);
  return {
    lineNet,
    refundKobo,
    orderDiscPart,
    taxPart,
    lineDiscPart,
    costPart,
    profitPart: lineNet - orderDiscPart - costPart,
  };
}
