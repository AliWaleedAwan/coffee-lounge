-- 0040 A short code per menu item (owner's request, Dec 2026): the cashier types it to add the
-- item, as on the old till. Optional; unique among live items, whatever the letter case.
ALTER TABLE cl.menu_items ADD COLUMN code text CHECK (code ~ '^[A-Za-z0-9-]{1,12}$');
CREATE UNIQUE INDEX menu_items_code_live ON cl.menu_items (lower(code))
  WHERE code IS NOT NULL AND archived_at IS NULL;
