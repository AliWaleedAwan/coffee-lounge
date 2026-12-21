-- 0042 Asked for by the owner, Dec 2026.
-- 1. The kitchen says when a ticket is ready, so the waiter's tablet and the guest's phone show it.
-- 2. Where an order is served (indoor, outdoor, lounge): a list kept in Settings. A table has its
--    place (dining_tables.area); a visit may name another one, otherwise it has its table's.
ALTER TABLE cl.kitchen_tickets ADD COLUMN ready_at timestamptz;
ALTER TABLE cl.dining_sessions ADD COLUMN location text CHECK (length(btrim(location)) BETWEEN 1 AND 60);

INSERT INTO cl.system_settings (key, value) VALUES
  ('floor.locations', '["Indoor sitting", "Outdoor sitting", "Lounge"]');
