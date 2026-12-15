-- Storekeepers now get most of what a manager has (see DEFAULT_ROLE_PERMISSIONS
-- in lib/constants.ts). Move only storekeepers still on the old default ticks;
-- anyone whose access was customised by hand keeps exactly what they have.
UPDATE "User"
SET "permissions" = '["customers.view","dashboard.view","expenses.view","pos.sell","products.barcode","products.cost_view","products.create","products.edit","products.view","purchases.manage","purchases.view","receipts.manage","reports.view","sales.view","sales.view_all","stock.adjust","stock.view","suppliers.manage","suppliers.view"]'
WHERE "role" = 'STOREKEEPER'
  AND "permissions" = '["dashboard.view","products.barcode","products.create","products.edit","products.view","purchases.manage","purchases.view","stock.adjust","stock.view","suppliers.view"]';
