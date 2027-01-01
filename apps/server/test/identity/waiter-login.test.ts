/**
 * Waiters on a waiter device (owner's request, Dec 2026): a name is enough, unless a manager gave
 * a PIN. Never on another kind of device, never for someone with more power than a waiter.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { identityFixture, OWNER, type Client, type IdentityFixture } from '../support/identity.ts';

let fx: IdentityFixture;
let owner: Client;
let tablet: Client;
const ids = { plain: '', pinned: '', mixed: '', extra: '' };

const call = async (
  client: Client,
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: object,
) => {
  const res = await client.call({
    method,
    url: `/api/staff/v1${path}`,
    ...(body ? { payload: body } : {}),
    ...(method === 'POST' ? { headers: { 'idempotency-key': randomUUID() } } : {}),
  });
  return { status: res.statusCode, body: res.body ? res.json<Record<string, unknown>>() : {} };
};
const entries = async () => {
  const r = await call(tablet, 'GET', '/auth/waiters');
  const items = r.body['items'] as { username: string; entry: string }[];
  return Object.fromEntries(items.map((i) => [i.username, i.entry]));
};

beforeAll(async () => {
  fx = await identityFixture();
  owner = await fx.loggedIn(OWNER.username, OWNER.password);
  tablet = await fx.newDevice('waiter');
  ids.plain = await fx.addUser('w-plain', ['waiter'], { mustChange: true });
  ids.pinned = await fx.addUser('w-pinned', ['waiter'], { pin: '2580' });
  ids.mixed = await fx.addUser('w-mixed', ['waiter', 'cashier']);
  ids.extra = await fx.addUser('w-extra', ['waiter']);
  await call(owner, 'PUT', `/users/${ids.extra}/permission-overrides/discounts.apply`, {
    effect: 'grant',
    reason: 'trusted',
  });
});
afterAll(async () => {
  await fx.close();
});

describe('waiter sign-in by name', () => {
  it('lists waiters on a waiter device only', async () => {
    expect(await entries()).toEqual({
      'w-plain': 'open',
      'w-pinned': 'pin',
      'w-mixed': 'ask',
      'w-extra': 'ask',
    });
    const counter = await fx.newDevice('reception');
    expect((await call(counter, 'GET', '/auth/waiters')).body).toEqual({
      available: false,
      items: [],
    });
    expect(
      (await call(counter, 'POST', '/auth/waiter-login', { username: 'w-plain' })).status,
    ).toBe(403);
  });

  it('one tap without a PIN, and no password change is asked there', async () => {
    const r = await call(tablet, 'POST', '/auth/waiter-login', { username: 'w-plain' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body['mustChangePassword']).toBe(false);
    expect((await call(tablet, 'GET', '/floor')).status).toBe(200);
    expect((await call(tablet, 'GET', '/users')).status).toBe(403);
  });

  it('asks for the PIN where there is one', async () => {
    const login = (pin?: string) =>
      call(tablet, 'POST', '/auth/waiter-login', { username: 'w-pinned', ...(pin ? { pin } : {}) });
    expect((await login()).status).toBe(401);
    expect((await login('1357')).status).toBe(401);
    expect((await login('2580')).status).toBe(200);
  });

  it('never lets an owner, another role or extra permissions in without a PIN', async () => {
    for (const username of [OWNER.username, 'w-mixed', 'w-extra', 'nobody'])
      expect(
        (await call(tablet, 'POST', '/auth/waiter-login', { username })).status,
      ).toBeGreaterThanOrEqual(401);
  });

  it('a manager with users.manage sets and removes a PIN; a waiter cannot', async () => {
    expect((await call(owner, 'PUT', `/users/${ids.plain}/pin`, { pin: '1111' })).status).toBe(400);
    expect((await call(owner, 'PUT', `/users/${ids.plain}/pin`, { pin: '4826' })).status).toBe(204);
    expect((await entries())['w-plain']).toBe('pin');
    expect((await call(owner, 'PUT', `/users/${ids.plain}/pin`, { pin: null })).status).toBe(204);
    expect((await entries())['w-plain']).toBe('open');
    await call(tablet, 'POST', '/auth/waiter-login', { username: 'w-plain' });
    expect((await call(tablet, 'PUT', `/users/${ids.pinned}/pin`, { pin: null })).status).toBe(403);

    await fx.addUser('w-mgr', ['manager']);
    await call(owner, 'PUT', '/roles/manager/permissions/users.manage', { reason: 'staff' });
    const manager = await fx.loggedIn('w-mgr');
    expect((await call(manager, 'PUT', `/users/${ids.plain}/pin`, { pin: '4826' })).status).toBe(
      204,
    );
    expect((await call(manager, 'PUT', `/users/${ids.extra}/pin`, { pin: '4826' })).status).toBe(
      403,
    );
    // The owner does not exist for a manager (owner's request, Jan 2027).
    expect((await call(manager, 'PUT', `/users/${fx.ownerId}/pin`, { pin: '4826' })).status).toBe(
      404,
    );
  });

  it('a permission switched off and on again keeps its limit for the role', async () => {
    const path = '/roles/waiter/permissions/orders.accept';
    await owner.call({ method: 'DELETE', url: `/api/staff/v1${path}?reason=testing` });
    await call(owner, 'PUT', path, { reason: 'testing' });
    const { rows } = await fx.pool.query<{ scope: unknown }>(
      `SELECT rp.scope FROM cl.role_permissions rp JOIN cl.roles r ON r.id = rp.role_id
        WHERE r.key = 'waiter' AND rp.permission_key = 'orders.accept'`,
    );
    expect(rows[0]?.scope).toEqual({ acceptance: 'assigned_tables' });
  });
});
