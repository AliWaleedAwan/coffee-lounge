/**
 * The owner's requests of Dec 2026: an order reaches the till by itself, the kitchen's Start and
 * Ready reach the waiter and the guest, and an order says where in the shop it is served.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { identityFixture, OWNER, type Client, type IdentityFixture } from '../support/identity.ts';

let fx: IdentityFixture;
let owner: Client;
let waiter: Client;
let variantId = '';
let tableId = '';
let sessionId = '';

const call = async (
  client: Client,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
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
const events = async (type: string) =>
  (
    await fx.pool.query<{ topics: string[] }>(
      'SELECT topics FROM cl.outbox_events WHERE event_type = $1 ORDER BY id',
      [type],
    )
  ).rows.map((r) => r.topics);
const table = async () => {
  const r = await call(owner, 'GET', '/floor');
  return (r.body['tables'] as { id: string; session: Record<string, unknown> | null }[]).find(
    (t) => t.id === tableId,
  )?.session;
};
const round = async () =>
  (
    (await call(owner, 'GET', `/sessions/${sessionId}`)).body['rounds'] as Record<string, unknown>[]
  )[0];

beforeAll(async () => {
  fx = await identityFixture();
  owner = await fx.loggedIn(OWNER.username, OWNER.password);
  await fx.addUser('pl-waiter', ['waiter']);
  waiter = await fx.loggedIn('pl-waiter', undefined, 'waiter');
  const { rows } = await fx.pool.query<{ id: string }>(
    `WITH c AS (INSERT INTO cl.menu_categories (name) VALUES ('Drinks') RETURNING id),
          i AS (INSERT INTO cl.menu_items (category_id, name) SELECT id, 'Latte' FROM c RETURNING id)
     INSERT INTO cl.menu_variants (item_id, name, price, is_default)
     SELECT id, 'Regular', 500, true FROM i RETURNING id::text`,
  );
  variantId = rows[0]?.id ?? '';
  const t = await call(owner, 'POST', '/tables', {
    code: 'L1',
    name: 'Lounge 1',
    area: 'Family Hall',
  });
  tableId = String(t.body['id']);
  const s = await call(waiter, 'POST', `/tables/${tableId}/sessions`, {});
  sessionId = String(s.body['id']);
});
afterAll(async () => {
  await fx.close();
});

describe('an order from a tablet', () => {
  it('tells the till and the floor by itself', async () => {
    const r = await call(waiter, 'POST', `/sessions/${sessionId}/rounds`, {
      lines: [{ variantId, qty: 1, modifierOptionIds: [] }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const [topics] = await events('round.placed');
    expect(topics).toEqual(expect.arrayContaining(['cashier', 'floor', `session:${sessionId}`]));
    expect(await table()).toMatchObject({ location: 'Family Hall', kitchen: 'sent' });
  });

  it('follows the kitchen: preparing, then ready, each told once', async () => {
    const queue = (await call(owner, 'GET', '/pickup')).body['tickets'] as {
      id: string;
      where: string;
    }[];
    const ticket = queue[0];
    expect(ticket?.where).toBe('Lounge 1 · Family Hall');
    const press = (step: string) => call(owner, 'POST', `/tickets/${ticket?.id ?? ''}/${step}`, {});

    expect((await press('start')).status).toBe(200);
    expect(await round()).toMatchObject({ preparing: true, ready: false });
    expect(await table()).toMatchObject({ kitchen: 'preparing' });

    expect((await press('ready')).status).toBe(200);
    expect((await press('ready')).status).toBe(200);
    expect(await round()).toMatchObject({ preparing: true, ready: true });
    expect(await table()).toMatchObject({ kitchen: 'ready' });

    expect(await events('ticket.started')).toHaveLength(1);
    const ready = await events('ticket.ready');
    expect(ready).toHaveLength(1);
    expect(ready[0]).toEqual(
      expect.arrayContaining(['cashier', 'floor', 'kitchen', `session:${sessionId}`]),
    );
  });
});

describe('where an order is served', () => {
  it('comes from the table, may be changed, and shows on the bill', async () => {
    const put = (location: string) =>
      call(waiter, 'PUT', `/sessions/${sessionId}/location`, { location });
    expect((await put('The moon')).status).toBe(400);
    expect((await put('Front Lawn')).status).toBe(200);
    const bill = await call(owner, 'GET', `/sessions/${sessionId}/bill`);
    expect(bill.body['session']).toMatchObject({ location: 'Front Lawn' });
    const bills = (await call(owner, 'GET', '/bills')).body['items'] as Record<string, unknown>[];
    expect(bills[0]).toMatchObject({ location: 'Front Lawn', kitchen: 'ready' });
  });

  it('moves with the guests to another table', async () => {
    const t = await call(owner, 'POST', '/tables', {
      code: 'I1',
      name: 'Indoor 1',
      area: 'Gazebo One',
    });
    const to = String(t.body['id']);
    const moved = await call(owner, 'POST', `/sessions/${sessionId}/transfer`, { toTableId: to });
    expect(moved.status, JSON.stringify(moved.body)).toBeLessThan(300);
    tableId = to;
    expect(await table()).toMatchObject({ location: 'Gazebo One' });
  });

  it('a takeaway at the till may name one; only a settings manager changes the list', async () => {
    const s = await call(owner, 'POST', '/sessions/takeaway', { location: 'Family Hall' });
    expect(s.status).toBe(201);
    const { rows } = await fx.pool.query<{ location: string }>(
      'SELECT location FROM cl.dining_sessions WHERE id = $1',
      [s.body['id']],
    );
    expect(rows[0]?.location).toBe('Family Hall');
    expect((await call(waiter, 'GET', '/locations')).body['items']).toContain('Family Hall');
    const list = { value: ['Family Hall', 'Roof'] };
    expect((await call(waiter, 'PATCH', '/settings/floor.locations', list)).status).toBe(403);
  });
});
