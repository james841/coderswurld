import { extraUnitsOf, sellUnitName } from "@/lib/pos";

/**
 * Stock in bigger units: 19 sachets with a roll of 10 reads "1 roll, 9 pcs".
 *
 * The shelf count is always kept in single pieces. This only changes how it is
 * shown, using the sizes the shop set on the product (pack, roll, carton and
 * its own units such as a Bag of 20). Wholesale is left out: it is a price for
 * a number of pieces, not a box the goods come in.
 */

type Sized = {
  packQty?: number | null;
  rollQty?: number | null;
  cartonQty?: number | null;
  extraUnits?: unknown;
};

export interface UnitSize {
  /** "roll", "carton", or the shop's own name ("bag"). */
  name: string;
  /** "rolls", "cartons", "bags". */
  plural: string;
  /** Pieces in one. */
  size: number;
}

/** The product's container sizes, biggest first. One entry per size. */
export function unitSizes(product: Sized): UnitSize[] {
  const out: UnitSize[] = [];
  const add = (name: string, plural: string, size: unknown) => {
    const n = Math.round(Number(size));
    if (!(n >= 2) || out.some((u) => u.size === n)) return;
    out.push({ name, plural, size: n });
  };
  add("carton", "cartons", product.cartonQty);
  add("pack", "packs", product.packQty);
  add("roll", "rolls", product.rollQty);
  for (const u of extraUnitsOf(product)) {
    add(sellUnitName(`X:${u.id}`, 1, u.name), sellUnitName(`X:${u.id}`, 2, u.name), u.qty);
  }
  return out.sort((a, b) => b.size - a.size);
}

export interface BreakdownPart {
  count: number;
  name: string;
}

/**
 * Split a piece count into the biggest units first, then the loose pieces.
 * Null when it would say nothing new: no container sizes, a part-piece count
 * (kg, litres), nothing in stock, or fewer pieces than the smallest unit.
 */
export function stockBreakdown(quantity: number, product: Sized, pieceUnit = "pcs"): BreakdownPart[] | null {
  return breakdownBySizes(quantity, unitSizes(product), pieceUnit);
}

/** Same as stockBreakdown, from sizes already worked out (biggest first). */
export function breakdownBySizes(quantity: number, sizes: UnitSize[], pieceUnit = "pcs"): BreakdownPart[] | null {
  if (!(quantity > 0) || !Number.isInteger(quantity)) return null;
  if (sizes.length === 0 || quantity < sizes[sizes.length - 1].size) return null;
  const parts: BreakdownPart[] = [];
  let left = quantity;
  for (const u of sizes) {
    const n = Math.floor(left / u.size);
    if (n > 0) {
      parts.push({ count: n, name: n === 1 ? u.name : u.plural });
      left -= n * u.size;
    }
  }
  if (left > 0) parts.push({ count: left, name: pieceUnit });
  return parts;
}

/** "1 roll, 9 pcs" / "2 cartons" / null. */
export function stockBreakdownText(quantity: number, product: Sized, pieceUnit = "pcs"): string | null {
  const parts = stockBreakdown(quantity, product, pieceUnit);
  if (!parts) return null;
  const fmt = new Intl.NumberFormat("en-NG");
  return parts.map((p) => `${fmt.format(p.count)} ${p.name}`).join(", ");
}

/** "1 roll, 9 pcs" from sizes already worked out, or null. */
export function breakdownTextBySizes(quantity: number, sizes: UnitSize[], pieceUnit = "pcs"): string | null {
  const parts = breakdownBySizes(quantity, sizes, pieceUnit);
  if (!parts) return null;
  const fmt = new Intl.NumberFormat("en-NG");
  return parts.map((p) => `${fmt.format(p.count)} ${p.name}`).join(", ");
}
