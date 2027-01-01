-- 1. Menu photos on the guest's and the waiter's menu can be switched off in Settings.
-- 2. The shop's own places (Family Hall, the gazebos, the lawns, the verandas) replace the
--    starting list, unless the owner has already changed it.
INSERT INTO cl.system_settings (key, value) VALUES ('menu.show_photos', 'true');

UPDATE cl.system_settings
   SET value = '["Family Hall", "Bachelor Room", "Gazebo One", "Gazebo Two", "Gazebo Three", "Gazebo Four", "Front Lawn", "Side Lawn", "Veranda Left Side", "Veranda Right Side"]'
 WHERE key = 'floor.locations'
   AND value = '["Indoor sitting", "Outdoor sitting", "Lounge"]'::jsonb;
