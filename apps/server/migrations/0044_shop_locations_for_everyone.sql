-- The shop's own places are offered everywhere, also where the owner had already changed the
-- list (0043 left a changed list alone). What is there stays, in its order; only missing places
-- are added, up to the setting's 30. The owner may rename or remove any of them afterwards.
WITH present AS (
  SELECT e.name, e.ord
    FROM cl.system_settings s,
         jsonb_array_elements_text(s.value) WITH ORDINALITY AS e(name, ord)
   WHERE s.key = 'floor.locations'
), wanted AS (
  SELECT w.name, w.ord
    FROM unnest(ARRAY['Family Hall', 'Bachelor Room', 'Gazebo One', 'Gazebo Two', 'Gazebo Three',
                      'Gazebo Four', 'Front Lawn', 'Side Lawn', 'Veranda Left Side',
                      'Veranda Right Side']) WITH ORDINALITY AS w(name, ord)
   WHERE NOT EXISTS (SELECT 1 FROM present p WHERE lower(p.name) = lower(w.name))
), merged AS (
  SELECT name, row_number() OVER (ORDER BY part, ord) AS place
    FROM (SELECT name, 1 AS part, ord FROM present
          UNION ALL SELECT name, 2, ord FROM wanted) x
)
UPDATE cl.system_settings
   SET value = (SELECT jsonb_agg(name ORDER BY place) FROM merged WHERE place <= 30)
 WHERE key = 'floor.locations' AND EXISTS (SELECT 1 FROM wanted);
