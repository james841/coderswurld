-- How long offline till sign-in lasts at each shop (Settings, Till). 30 days
-- for everyone to start with; the owner can pick 7, 14, 30, 60 or 90.
ALTER TABLE "OrgSettings" ADD COLUMN "offlineSignInDays" INTEGER NOT NULL DEFAULT 30;


