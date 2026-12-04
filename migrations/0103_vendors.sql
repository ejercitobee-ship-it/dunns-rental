-- A managed vendor roster that backs the expense "Vendor" dropdown, so the same
-- vendor stops being entered under slightly different spellings (the duplication
-- the 1099 cleanup tool exists to fix after the fact). Expenses still store the
-- vendor as a name string (tax/1099 reporting and the merge tool keep working);
-- this table governs which names are offered.
CREATE TABLE IF NOT EXISTS vendors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  company_name TEXT,
  -- Set when this vendor is also a handyman on the maintenance roster, so the
  -- two stay linked. Nulled (not deleted) if that handyman is removed.
  handyman_id TEXT REFERENCES handymen(id) ON DELETE SET NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER DEFAULT (unixepoch()),
  updated_at INTEGER DEFAULT (unixepoch())
);

-- One row per name, case-insensitively, so "Home Depot" and "home depot" can't
-- both sit in the roster. The add endpoint relies on this to stay idempotent.
CREATE UNIQUE INDEX IF NOT EXISTS idx_vendors_name_nocase ON vendors(name COLLATE NOCASE);

-- Seed from the handymen roster first (already-managed contractors), linking
-- each vendor back to its handyman record.
INSERT OR IGNORE INTO vendors (id, name, company_name, handyman_id)
SELECT lower(hex(randomblob(16))), trim(h.name), h.company_name, h.id
FROM handymen h
WHERE h.name IS NOT NULL AND trim(h.name) != '';

-- Then seed from the distinct vendor names already used on expenses, deduped
-- case-insensitively; anything already added above (a handyman by that name) is
-- skipped by the unique index.
INSERT OR IGNORE INTO vendors (id, name)
SELECT lower(hex(randomblob(16))), vendor FROM (
  SELECT trim(vendor) AS vendor FROM expenses
  WHERE vendor IS NOT NULL AND trim(vendor) != ''
  GROUP BY lower(trim(vendor))
);
