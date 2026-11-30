import type { Prisma, PrismaClient } from "@prisma/client";

/**
 * Every price going up or down is written down here, so the shop can see
 * "prices changed this week" (cashiers especially: the price on the shelf
 * label may be old) and look back later at what changed and who changed it.
 *
 * Selling prices (unit, wholesale, pack, roll, carton) also stamp the
 * product's priceChangedAt, which the till and the product list show as
 * "New price" for 7 days.
 */
export const PRICE_KINDS = ["UNIT", "WHOLESALE", "PACK", "ROLL", "CARTON", "COST"] as const;
export type PriceKind = (typeof PRICE_KINDS)[number];

/** How long a change is shown as new. */
export const NEW_PRICE_DAYS = 7;
export const NEW_PRICE_MS = NEW_PRICE_DAYS * 24 * 60 * 60 * 1000;

export const PRICE_KIND_LABEL: Record<string, string> = {
  UNIT: "Selling price",
  WHOLESALE: "Wholesale price",
  PACK: "Pack price",
  ROLL: "Roll price",
  CARTON: "Carton price",
  COST: "Cost price",
};

export interface PriceSet {
  sellingPriceKobo?: number;
  wholesalePriceKobo?: number;
  packPriceKobo?: number;
  rollPriceKobo?: number;
  cartonPriceKobo?: number;
  costPriceKobo?: number;
}

const FIELD: Record<PriceKind, keyof PriceSet> = {
  UNIT: "sellingPriceKobo",
  WHOLESALE: "wholesalePriceKobo",
  PACK: "packPriceKobo",
  ROLL: "rollPriceKobo",
  CARTON: "cartonPriceKobo",
  COST: "costPriceKobo",
};

/** True when this change was shown as "new" within the last 7 days. */
export function isNewPrice(changedAt: Date | string | null | undefined, now = Date.now()): boolean {
  if (!changedAt) return false;
  const t = typeof changedAt === "string" ? Date.parse(changedAt) : changedAt.getTime();
  return Number.isFinite(t) && now - t < NEW_PRICE_MS;
}

type Db = Prisma.TransactionClient | PrismaClient;

/**
 * Compare old and new prices and record whatever moved. `after` holds only the
 * prices being written; anything missing is unchanged.
 */
export async function recordPriceChanges(
  db: Db,
  args: {
    organizationId: string;
    productId: string;
    productName: string;
    before: PriceSet;
    after: PriceSet;
    source: "EDIT" | "IMPORT" | "PURCHASE";
    userName?: string | null;
  },
): Promise<number> {
  const rows: Prisma.PriceChangeCreateManyInput[] = [];
  for (const kind of PRICE_KINDS) {
    const f = FIELD[kind];
    const oldKobo = args.before[f];
    const newKobo = args.after[f];
    if (typeof oldKobo !== "number" || typeof newKobo !== "number" || oldKobo === newKobo) continue;
    // Setting a price for the first time (0 → something) on a brand-new pack
    // is still worth showing: the till now sells it that way.
    rows.push({
      organizationId: args.organizationId,
      productId: args.productId,
      productName: args.productName,
      kind,
      oldKobo,
      newKobo,
      source: args.source,
      userName: args.userName ?? null,
    });
  }
  if (rows.length === 0) return 0;
  await db.priceChange.createMany({ data: rows });
  if (rows.some((r) => r.kind !== "COST")) {
    await db.product.updateMany({
      where: { id: args.productId, organizationId: args.organizationId },
      data: { priceChangedAt: new Date() },
    });
  }
  return rows.length;
}
