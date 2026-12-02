import { z } from "zod";

import { PRODUCT_UNITS } from "./constants";
import { parseMoneyInput } from "./money";

/**
 * Product input validation and normalisation, shared by the API routes and the
 * client form.
 *
 * WHY THE SCHEMA LIVES OUTSIDE THE ROUTE
 * --------------------------------------
 * The form needs to show the same messages the API would return, without a round
 * trip — and, more importantly, the two must not drift. A field the form marks
 * optional and the API marks required is a bug the user finds, not the compiler.
 * `lib/constants.ts` carries no `server-only` marker, so importing this from a
 * client component is safe.
 *
 * MONEY ENTERS AS A STRING
 * ------------------------
 * Prices arrive as whatever the user typed: "1,250", "₦1250.50", "1250". They are
 * parsed once, here, into integer kobo, and every consumer downstream sees only
 * the integer. Letting a float through the boundary is how a till ends up
 * computing change with 0.30000000000000004.
 */

/** A money field that arrives as typed text and becomes integer kobo. */
const moneyField = (label: string) =>
  z
    .union([z.string(), z.number()])
    .transform((value, ctx) => {
      if (typeof value === "number") {
        if (!Number.isFinite(value)) {
          ctx.addIssue({ code: "custom", message: `Enter a valid ${label}.` });
          return z.NEVER;
        }
        return Math.round(value);
      }
      const trimmed = value.trim();
      if (trimmed === "") return 0;
      const parsed = parseMoneyInput(trimmed);
      if (Number.isNaN(parsed)) {
        ctx.addIssue({ code: "custom", message: `Enter a valid ${label}.` });
        return z.NEVER;
      }
      if (parsed < 0) {
        ctx.addIssue({ code: "custom", message: `${label} cannot be negative.` });
        return z.NEVER;
      }
      // Kobo in, kobo out. A shop that needs sub-kobo pricing does not exist,
      // and rounding here is what keeps the rest of the system in integers.
      return Math.round(parsed * 100);
    })
    .pipe(z.number().int().min(0).max(9_999_999_999));

/** A quantity that may be fractional — 0.75 kg of rice is a real line item. */
const quantityField = z
  .union([z.string(), z.number()])
  .transform((value, ctx) => {
    const parsed = typeof value === "number" ? value : Number(String(value).replace(/[^0-9.\-]/g, ""));
    if (!Number.isFinite(parsed)) {
      ctx.addIssue({ code: "custom", message: "Enter a number." });
      return z.NEVER;
    }
    return parsed;
  })
  .pipe(z.number().min(0).max(9_999_999));

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null));

const UNIT_VALUES = PRODUCT_UNITS.map((u) => u.value) as [string, ...string[]];

/**
 * The write shape.
 *
 * `openingStock` is not a `Product` column — it is the quantity that seeds the
 * ledger at create time, and it is here rather than in a separate endpoint
 * because a shopkeeper adding "50 bags of rice" thinks of that as one action.
 */
export const ProductInputSchema = z.object({
  name: z.string().trim().min(2, "Give the product a name.").max(160),

  sku: z
    .string()
    .trim()
    .max(40)
    .optional()
    .transform((v) => (v && v.length > 0 ? v.toUpperCase() : null)),

  barcode: z
    .string()
    .trim()
    .max(64)
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),

  categoryId: z.string().trim().max(40).nullish().transform((v) => v || null),
  /** Supermarket or Pharmacy. Ignored unless the shop has departments on. */
  department: z.enum(["SUPERMARKET", "PHARMACY"]).optional(),
  supplierId: z.string().trim().max(40).nullish().transform((v) => v || null),

  description: optionalText(2000),
  unit: z.enum(UNIT_VALUES).default("pcs"),
  packSize: optionalText(60),

  costPrice: moneyField("cost price").default(0),
  sellingPrice: moneyField("selling price").default(0),
  /** Price of ONE wholesale lot (wholesaleMinQty units together). */
  wholesalePrice: moneyField("wholesale price").default(0),
  /** Units in one wholesale lot ("wholesale starts from 6"). */
  wholesaleMinQty: z.coerce.number().int().min(1).max(100_000).default(12),
  /** Units in one pack (12 bottles). 0 = no pack. */
  packQty: z.coerce.number().int().min(0).max(100_000).default(0),
  /** Price of ONE pack. */
  packPrice: moneyField("pack price").default(0),
  rollQty: z.coerce.number().int().min(0).max(100_000).default(0),
  rollPrice: moneyField("roll price").default(0),
  cartonQty: z.coerce.number().int().min(0).max(100_000).default(0),
  cartonPrice: moneyField("carton price").default(0),
  /**
   * The shop's own selling units, named by them: a Bag of 20, a Crate of 24.
   * Price is in naira like the other price fields.
   */
  extraUnits: z
    .array(
      z.object({
        id: z.string().regex(/^[A-Za-z0-9]{1,16}$/),
        name: z.string().trim().min(1, "Give the unit a name.").max(30, "Keep the name short."),
        qty: z.coerce.number().int().min(0).max(100_000),
        price: moneyField("unit price"),
      }),
    )
    .max(8, "Up to 8 of your own selling units.")
    .default([]),

  minStock: quantityField.default(0),
  /** Quantity at the branch on create. Ignored on edit — stock moves via the ledger. */
  openingStock: quantityField.optional(),

  trackExpiry: z.coerce.boolean().default(false),
  expiryDate: z
    .string()
    .trim()
    .nullish()
    .transform((v) => (v && v.length > 0 ? new Date(v) : null))
    .refine((d) => d === null || !Number.isNaN(d.getTime()), "Enter a valid date."),

  imageUrl: optionalText(500),
  imageThumb: optionalText(4000),
});

export type ProductInput = z.infer<typeof ProductInputSchema>;

/**
 * The same shape for edits, where every field is optional so a PATCH that only
 * changes a price doesn't blank the description.
 */
export const ProductPatchSchema = ProductInputSchema.partial();

export type ProductPatch = z.infer<typeof ProductPatchSchema>;

export const ProductQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  categoryId: z.string().trim().max(40).optional(),
  supplierId: z.string().trim().max(40).optional(),
  department: z.enum(["SUPERMARKET", "PHARMACY"]).optional(),
  /** LOW | OUT | EXPIRING | EXPIRED | NONE — the stock health filter. */
  stock: z.enum(["LOW", "OUT", "EXPIRING", "EXPIRED"]).optional(),
  sort: z
    .enum(["name", "recent", "price", "stock", "expiry"])
    .default("recent"),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  perPage: z.coerce.number().int().min(10).max(100).default(25),
  includeInactive: z.coerce.boolean().default(false),
});

export type ProductQuery = z.infer<typeof ProductQuerySchema>;

/**
 * Cross-field checks that a field-level schema can't express.
 *
 * These are the rules a shopkeeper would state out loud, so the messages are
 * written the way they'd say them.
 */
export function productBusinessRules(input: {
  costPrice?: number;
  sellingPrice?: number;
  wholesalePrice?: number;
  wholesaleMinQty?: number;
  packQty?: number;
  packPrice?: number;
  rollQty?: number;
  rollPrice?: number;
  cartonQty?: number;
  cartonPrice?: number;
  extraUnits?: { id: string; name: string; qty: number; price: number }[];
  trackExpiry?: boolean;
  expiryDate?: Date | null;
  name?: string;
}): Record<string, string> {
  const problems: Record<string, string> = {};

  const cost = input.costPrice ?? 0;
  const selling = input.sellingPrice ?? 0;
  const wholesale = input.wholesalePrice ?? 0;

  /*
   * Selling below cost is not an error — clearance and loss-leaders are real,
   * and a shop that has already bought the stock sometimes has to. It is a
   * warning the form shows, and the API allows it. Blocking it would make the
   * software argue with someone about their own business.
   */

  // Wholesale and pack prices are for the whole lot or pack, so compare them
  // with buying the same number one by one.
  const lotQty = Math.max(1, input.wholesaleMinQty ?? 1);
  if (wholesale > 0 && selling > 0 && wholesale > selling * lotQty) {
    problems.wholesalePrice = `One wholesale (${lotQty}) costs more than buying ${lotQty} one by one. Enter the price for all ${lotQty} together.`;
  }
  // Packs, rolls and cartons follow the same rules: at least 2 in one, a price
  // for the whole thing, and not dearer than buying them one by one.
  const bulk: [string, string, number, number][] = [
    ["pack", "pack", input.packQty ?? 0, input.packPrice ?? 0],
    ["roll", "roll", input.rollQty ?? 0, input.rollPrice ?? 0],
    ["carton", "carton", input.cartonQty ?? 0, input.cartonPrice ?? 0],
  ];
  for (const [key, name, qty, price] of bulk) {
    const qtyField = `${key}Qty`;
    const priceField = `${key}Price`;
    if (qty === 1) {
      problems[qtyField] = `A ${name} needs at least 2 in it. Leave it empty if you don't sell by the ${name}.`;
    } else if (qty >= 2 && price === 0) {
      problems[priceField] = `Enter the price of one whole ${name}.`;
    } else if (price > 0 && qty < 2) {
      problems[qtyField] = `How many are in one ${name}?`;
    } else if (price > 0 && selling > 0 && price > selling * qty) {
      problems[priceField] = `One ${name} costs more than buying ${qty} one by one. Enter the price for the whole ${name}.`;
    }
  }

  // The shop's own units: same rules, and no two with the same name.
  const seen = new Set<string>([
    ...((input.packQty ?? 0) >= 2 ? ["pack"] : []),
    ...((input.rollQty ?? 0) >= 2 ? ["roll"] : []),
    ...((input.cartonQty ?? 0) >= 2 ? ["carton"] : []),
  ]);
  (input.extraUnits ?? []).forEach((u, i) => {
    const name = u.name.trim();
    const key = name.toLowerCase();
    const field = `extraUnits.${i}`;
    if (seen.has(key)) problems[field] = `You already have a "${name}". Use a different name.`;
    else if (u.qty < 2) problems[field] = `How many are in one ${name}? At least 2.`;
    else if (!(u.price > 0)) problems[field] = `Enter the price of one whole ${name}.`;
    else if (selling > 0 && u.price > selling * u.qty) {
      problems[field] = `One ${name} costs more than buying ${u.qty} one by one. Enter the price for the whole ${name}.`;
    }
    seen.add(key);
  });

  if (cost > 0 && selling === 0) {
    problems.sellingPrice = "You've entered a cost but no selling price.";
  }

  if (input.trackExpiry && !input.expiryDate) {
    problems.expiryDate = "Add the expiry date, or turn expiry tracking off.";
  }

  if (input.expiryDate && input.trackExpiry === false) {
    // The reverse: a date with tracking off is silently ignored, which is worse
    // than saying so, since the product then never appears in expiry alerts.
    problems.trackExpiry = "Turn expiry tracking on for this date to be watched.";
  }

  return problems;
}

/** Turn the form's units (price in kobo already, from moneyField) into what's stored. */
export function toStoredUnits(units: { id: string; name: string; qty: number; price: number }[] | undefined) {
  return (units ?? [])
    .filter((u) => u.name.trim() && u.qty >= 2 && u.price > 0)
    .map((u) => ({ id: u.id, name: u.name.trim().slice(0, 30), qty: Math.round(u.qty), priceKobo: Math.round(u.price) }));
}
