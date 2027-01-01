-- 0048 A manager may install a new version too (owner's request, Jan 2027). The permission is no
-- longer the owner's alone, so the owner can also take it from a manager; other roles stay refused.
-- The owner may have given it to managers by hand already.
UPDATE cl.permissions SET is_protected = false WHERE key = 'system.update';
DELETE FROM cl.role_permission_policy
 WHERE permission_key = 'system.update' AND role_id = (SELECT id FROM cl.roles WHERE key = 'manager');
INSERT INTO cl.role_permissions (role_id, permission_key, scope)
SELECT id, 'system.update', NULL FROM cl.roles WHERE key = 'manager'
ON CONFLICT (role_id, permission_key) DO NOTHING;
