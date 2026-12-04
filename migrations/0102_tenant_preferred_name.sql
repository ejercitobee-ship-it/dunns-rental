-- A tenant can have a preferred name (what they go by day to day) separate from
-- the legal first/last name on the lease. The legal name stays on leases,
-- receipts, and official documents; the preferred name is used where we address
-- the person in the UI and portal. Nullable free text, no backfill needed.
ALTER TABLE tenants ADD COLUMN preferred_name TEXT;
