// Read-only health check of a database against the app's migrations.
//
//   node tools/check-live-db.mjs
//
// Uses DIRECT_URL (or DATABASE_URL) from the terminal, the same way
// "npx prisma migrate deploy" does. Everything runs inside a READ ONLY
// transaction, so it cannot change anything. It prints no passwords or
// connection strings, only the database host.

import pg from "pg";

const raw = process.env.DIRECT_URL?.trim() || process.env.DATABASE_URL?.trim();
if (!raw) {
  console.error("Set DIRECT_URL (or DATABASE_URL) in this terminal first.");
  process.exit(1);
}
const url = new URL(raw);
const local = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
url.searchParams.delete("sslmode");

const client = new pg.Client({
  connectionString: url.toString(),
  ssl: local ? false : { rejectUnauthorized: false },
});

const line = (s = "") => console.log(s);
const naira = (k) => `N${(Number(k) / 100).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

try {
  await client.connect();
  await client.query("BEGIN READ ONLY");
  line(`Database host: ${url.hostname}`);
  line();

  // 1. What Prisma thinks has been applied.
  line("1. Prisma's record (newest first)");
  const m = await client.query(
    `SELECT migration_name, finished_at IS NOT NULL AS done, rolled_back_at IS NOT NULL AS rolled_back
       FROM "_prisma_migrations" ORDER BY started_at DESC LIMIT 12`,
  );
  for (const r of m.rows) {
    line(`   ${r.migration_name}  ${r.done ? "applied" : r.rolled_back ? "rolled back" : "FAILED"}`);
  }
  line();

  // 2. Which pieces of each pending migration are already in the database.
  const col = async (table, column) =>
    (
      await client.query(
        `SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`,
        [table, column],
      )
    ).rowCount > 0;
  const tbl = async (table) =>
    (
      await client.query(
        `SELECT 1 FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = $1`,
        [table],
      )
    ).rowCount > 0;
  const idx = async (name) =>
    (await client.query(`SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = $1`, [name]))
      .rowCount > 0;

  const checks = {
    "20261130100000_packs_and_lots": [
      ["Product.packQty", () => col("Product", "packQty")],
      ["Product.packPriceKobo", () => col("Product", "packPriceKobo")],
      ["SaleItem.sellUnit", () => col("SaleItem", "sellUnit")],
      ["SaleItem.sellQty", () => col("SaleItem", "sellQty")],
      ["SaleItem.sellSize", () => col("SaleItem", "sellSize")],
      ["SaleItem.sellPriceKobo", () => col("SaleItem", "sellPriceKobo")],
    ],
    "20261130200000_rolls_cartons_price_changes": [
      ["Product.rollQty", () => col("Product", "rollQty")],
      ["Product.rollPriceKobo", () => col("Product", "rollPriceKobo")],
      ["Product.cartonQty", () => col("Product", "cartonQty")],
      ["Product.cartonPriceKobo", () => col("Product", "cartonPriceKobo")],
      ["Product.priceChangedAt", () => col("Product", "priceChangedAt")],
      ["PriceChange table", () => tbl("PriceChange")],
      ["PriceChange index (org, date)", () => idx("PriceChange_organizationId_createdAt_idx")],
      ["PriceChange index (product)", () => idx("PriceChange_productId_idx")],
    ],
    "20261202100000_returns_and_own_units": [
      ["Sale.voidedAt", () => col("Sale", "voidedAt")],
      ["Product.extraUnits", () => col("Product", "extraUnits")],
      ["SaleItem.sellName", () => col("SaleItem", "sellName")],
    ],
    "20261203100000_item_returns": [
      ["Sale.returnedKobo", () => col("Sale", "returnedKobo")],
      ["SaleItem.returnedQty", () => col("SaleItem", "returnedQty")],
      ["SaleReturn table", () => tbl("SaleReturn")],
    ],
    "20261221100000_offline_signin_days": [["OrgSettings.offlineSignInDays", () => col("OrgSettings", "offlineSignInDays")]],
    "20261222100000_price_change_confirm": [
      ["PriceChange.confirmedAt", () => col("PriceChange", "confirmedAt")],
      ["PriceChange.confirmedByName", () => col("PriceChange", "confirmedByName")],
    ],
  };
  line("2. What is already in the database");
  for (const [name, list] of Object.entries(checks)) {
    line(`   ${name}`);
    for (const [label, fn] of list) line(`      ${(await fn()) ? "yes" : "NO "}  ${label}`);
  }
  line();

  // 3. Wholesale prices: per piece (old meaning) or for the whole bundle (new)?
  line("3. Wholesale prices");
  const w = await client.query(
    `SELECT name, "sellingPriceKobo" AS "priceKobo", "wholesaleMinQty", "wholesalePriceKobo"
       FROM "Product"
      WHERE "wholesalePriceKobo" > 0 AND "wholesaleMinQty" > 1
      ORDER BY "updatedAt" DESC`,
  );
  const perPiece = w.rows.filter((r) => Number(r.wholesalePriceKobo) < Number(r.priceKobo));
  line(`   Products with a wholesale price: ${w.rowCount}`);
  line(`   Of those, wholesale price is BELOW one piece's price (looks per piece): ${perPiece.length}`);
  line(`   Wholesale price is at or above one piece's price (looks like the whole bundle): ${w.rowCount - perPiece.length}`);
  for (const r of w.rows.slice(0, 10)) {
    line(
      `      ${String(r.name).slice(0, 34).padEnd(34)} one piece ${naira(r.priceKobo).padStart(10)}   wholesale from ${String(r.wholesaleMinQty).padStart(3)}: ${naira(r.wholesalePriceKobo)}`,
    );
  }
  line();

  // 4. Storekeepers still on the old, smaller permission set.
  const sk = await client.query(
    `SELECT count(*)::int AS n FROM "User" WHERE "role" = 'STOREKEEPER'
        AND "permissions" = '["dashboard.view","products.barcode","products.create","products.edit","products.view","purchases.manage","purchases.view","stock.adjust","stock.view","suppliers.view"]'`,
  );
  line(`4. Storekeepers still on the old permission set: ${sk.rows[0].n}`);

  await client.query("ROLLBACK");
  line();
  line("Done. Nothing was changed.");
} catch (e) {
  console.error("Check failed:", e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
