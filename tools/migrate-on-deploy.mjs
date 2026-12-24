// Runs during "npm run build". On a live (production) Vercel deploy it brings
// the database up to date with "prisma migrate deploy" before the new code is
// built, so the live site never runs code that needs a column the database
// doesn't have yet.
//
// Everywhere else it does nothing:
// - Vercel preview deploys (test versions from other branches) share the live
//   database settings, and must never change live data.
// - "npm run build" on your own computer leaves your local database alone;
//   run "npx prisma migrate deploy" yourself when you want it updated.
//
// If an update fails, this stops the build. Vercel then keeps the version
// that is already live, so the site stays up and the error is in the build log.

import { spawnSync } from "node:child_process";

if (process.env.VERCEL_ENV !== "production") {
  console.log("[migrate] Not a live Vercel deploy, so the database is left alone.");
  process.exit(0);
}

if (!process.env.DIRECT_URL?.trim()) {
  console.error(
    "[migrate] DIRECT_URL is not set in Vercel. Database updates need the Supabase " +
      "Session pooler string (port 5432). Add it under Settings, Environment Variables, " +
      "then redeploy. The live site was not changed.",
  );
  process.exit(1);
}

console.log("[migrate] Live deploy: bringing the database up to date...");
const result = spawnSync("npx", ["prisma", "migrate", "deploy"], { stdio: "inherit", shell: true });

if (result.status !== 0) {
  console.error(
    "[migrate] The database update failed, so this deploy was stopped. " +
      "The live site keeps running the previous version. See the error above.",
  );
  process.exit(result.status ?? 1);
}
console.log("[migrate] Database is up to date.");
