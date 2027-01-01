/**
 * The owner's requests of Jan 2027: ordering on the shop's own screen without a login, guests'
 * orders straight to the kitchen, and order numbers that are one running count without a date.
 */
import { randomUUID } from 'node:crypto';
import { Decimal } from '@cl/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  activateRecipe,
  createInventoryItem,
  createRecipeDraft,
  postOpeningBalance,
  setStockMode,
} from '../../src/modules/stock/index.ts';
import { redactDeliveryDetails } from '../../src/modules/delivery/index.ts';
import { withTransaction } from '../../src/platform/db/tx.ts';
import { identityFixture, OWNER, type Client, type IdentityFixture } from '../support/identity.ts';

let fx: IdentityFixture;
let owner: Client;
let latte = '';
let tart = '';

const staff = async (method: 'GET' | 'POST' | 'PATCH', path: string, body?: object) => {
  const res = await owner.call({
    method,
    url: `/api/staff/v1${path}`,
    ...(body ? { payload: body } : {}),
    ...(method === 'POST' ? { headers: { 'idempotency-key': randomUUID() } } : {}),
  });
  return { status: res.statusCode, body: res.body ? res.json<Record<string, unknown>>() : {} };
};
const guest = async (
  method: 'GET' | 'POST',
  path: string,
  body?: object,
  key: string = randomUUID(),
  cookies: Record<string, string> = {},
) => {
  const res = await fx.customer.inject({
    method,
    url: `/api/customer/v1${path}`,
    cookies,
    ...(body ? { payload: body } : {}),
    ...(method === 'POST' ? { headers: { 'idempotency-key': key } } : {}),
  });
  return { status: res.statusCode, body: res.json<Record<string, unknown>>(), res };
};
const line = (variantId: string, qty = 1) => ({ variantId, qty, modifierOptionIds: [] });
const order = (location: string | null, lines = [line(latte)], key?: string) =>
  guest('POST', '/self-order/rounds', { ...someone, lines, location }, key);
/** What the welcome screen asks for. */
const someone = { customerName: 'Hamza', customerPhone: '03001234567' };
const setting = async (key: string, value: unknown) => {
  const items = (await staff('GET', '/settings')).body['items'] as {
    key: string;
    value: unknown;
    version: number;
  }[];
  const now = items.find((i) => i.key === key);
  return {
    was: now?.value,
    ...(await staff('PATCH', `/settings/${key}`, { value, expectedVersion: now?.version })),
  };
};
const saved = async (orderNo: unknown) =>
  (
    await fx.pool.query<Record<string, unknown>>(
      `SELECT s.order_type, s.location, s.customer_name, s.customer_phone, r.status, r.source, r.decided_by,
              (SELECT count(*)::int FROM cl.kitchen_tickets k WHERE k.round_id = r.id) AS tickets
         FROM cl.dining_sessions s JOIN cl.order_rounds r ON r.session_id = s.id
        WHERE s.session_no = $1`,
      [orderNo],
    )
  ).rows;

beforeAll(async () => {
  fx = await identityFixture({ sessionRole: 'cl_app' });
  owner = await fx.loggedIn(OWNER.username, OWNER.password);
  const cat = await staff('POST', '/menu/categories', { name: 'Self order' });
  const item = async (name: string) =>
    (
      (
        await staff('POST', '/menu/items', {
          categoryId: cat.body['id'],
          name,
          variants: [{ name: 'Regular', price: '500' }],
        })
      ).body['variantIds'] as string[]
    )[0] ?? '';
  latte = await item('Latte');
  tart = await item('Lemon tart');
});
afterAll(async () => {
  await fx.close();
});

describe('the shop’s own order screen', () => {
  it('shows the menu and the locations to anyone', async () => {
    const { status, body } = await guest('GET', '/self-order');
    expect(status).toBe(200);
    expect(body['locations']).toContain('Family Hall');
    expect(JSON.stringify(body['categories'])).toContain('Latte');
  });

  it('sends the order to the kitchen at once, with its location, and leaves no cookie', async () => {
    const r = await order('Family Hall', [line(latte, 2)]);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ total: '1000.00', waiting: false });
    expect(r.res.cookies).toEqual([]);
    expect(await saved(r.body['orderNo'])).toEqual([
      {
        order_type: 'takeaway',
        location: 'Family Hall',
        customer_name: 'Hamza',
        customer_phone: '03001234567',
        status: 'accepted',
        source: 'qr',
        decided_by: null,
        tickets: 1,
      },
    ]);
    const pickup = (await staff('GET', '/pickup')).body['tickets'] as Record<string, unknown>[];
    expect(pickup.at(-1)).toMatchObject({
      ticketNo: r.body['orderNo'],
      where: `Takeaway ${String(r.body['orderNo'])} · Family Hall`,
    });
    // The till can take the money for it.
    const bills = (await staff('GET', '/bills')).body['items'] as Record<string, unknown>[];
    expect(bills.map((b) => b['sessionNo'])).toContain(r.body['orderNo']);
  });

  it('a second press with the same key is the same order; the next person gets their own', async () => {
    const key = randomUUID();
    const first = await order(null, [line(latte)], key);
    const again = await order(null, [line(latte)], key);
    expect(again.body).toEqual(first.body);
    expect((await order(null)).body['orderNo']).not.toBe(first.body['orderNo']);
  });

  it('needs a name and a mobile number of 11 digits', async () => {
    for (const wrong of [
      { customerName: ' ' },
      { customerPhone: '0300123456' },
      { customerPhone: '030012345678' },
      { customerPhone: '12345678901' },
      { customerPhone: '0300-123456' },
    ]) {
      const r = await guest('POST', '/self-order/rounds', {
        ...someone,
        ...wrong,
        lines: [line(latte)],
        location: null,
      });
      expect(r.status, JSON.stringify(wrong)).toBe(400);
    }
  });

  it('forgets the name and number after the months set for deliveries', async () => {
    const r = await order(null);
    const of = async () => (await saved(r.body['orderNo']))[0];
    const later = new Date('2030-01-01T12:00:00Z');
    const redact = () => withTransaction(fx.pool, (tx) => redactDeliveryDetails(tx, later));
    await redact();
    expect(await of()).toMatchObject({ customer_name: 'Hamza' }); // not paid yet
    await fx.pool.query(
      `UPDATE cl.dining_sessions SET status = 'cancelled', closed_at = now() WHERE session_no = $1`,
      [r.body['orderNo']],
    );
    expect((await redact()).redacted).toBe(1);
    expect(await of()).toMatchObject({ customer_name: null, customer_phone: null });
  });

  it('refuses a location the shop does not have, and an empty order', async () => {
    expect((await order('The moon')).status).toBe(400);
    expect((await order('Family Hall', [])).status).toBe(400);
  });

  it('says which item ran out, without naming the ingredient, and saves nothing', async () => {
    await withTransaction(fx.pool, async (tx) => {
      const who = {
        actor: { kind: 'user' as const, userId: fx.ownerId },
        correlationId: randomUUID(),
      };
      const lemons = await createInventoryItem(tx, who, {
        sku: 'LEMON',
        name: 'Secret lemons',
        baseUom: 'pcs',
      });
      await postOpeningBalance(tx, { actorUserId: fx.ownerId, businessDate: '2027-01-01' }, who, {
        itemId: lemons.id,
        qty: new Decimal('1'),
        unitCost: new Decimal('20'),
      });
      const draft = await createRecipeDraft(tx, {
        variantId: tart,
        components: [{ itemId: lemons.id, qtyBase: '1' }],
      });
      await activateRecipe(tx, who, draft.id);
      await setStockMode(tx, who, tart, 'recipe');
    });
    const count = async () =>
      (await fx.pool.query('SELECT 1 FROM cl.dining_sessions')).rowCount ?? 0;
    const before = await count();
    const r = await order('Family Hall', [line(latte), line(tart, 2)]);
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({ code: 'INSUFFICIENT_STOCK', lineNos: [2] });
    expect(JSON.stringify(r.body)).not.toMatch(/lemon/i);
    expect(await count()).toBe(before);
  });
});

describe('an order from a guest’s phone', () => {
  const fromPhone = async () => {
    const qr = await staff('POST', '/qr-entry-points/generate', { tableIds: [], counter: true });
    const token = (qr.body['items'] as { token: string }[])[0]?.token ?? '';
    const scan = await guest('GET', `/entry/${token}`);
    const cookies = Object.fromEntries(scan.res.cookies.map((c) => [c.name, c.value]));
    const sent = await guest('POST', '/rounds', { lines: [line(latte)] }, randomUUID(), cookies);
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    return { scan: scan.body, round: sent.body['round'] as Record<string, unknown> };
  };

  it('goes straight to the kitchen, and the till hears of it', async () => {
    const { scan, round } = await fromPhone();
    expect(scan['staffApprove']).toBe(false);
    expect(round['status']).toBe('accepted');
    const { rowCount } = await fx.pool.query(
      `SELECT 1 FROM cl.outbox_events WHERE event_type = 'round.placed' AND entity_id = $1`,
      [round['id']],
    );
    expect(rowCount).toBe(1);
  });

  it('waits for staff where the owner switches that on', async () => {
    expect((await setting('orders.guest_approval', true)).status).toBe(200);
    try {
      const { scan, round } = await fromPhone();
      expect(scan['staffApprove']).toBe(true);
      expect(round['status']).toBe('pending_approval');
      const self = await order('Family Hall');
      expect(self.body['waiting']).toBe(true);
      expect((await saved(self.body['orderNo']))[0]).toMatchObject({ tickets: 0 });
    } finally {
      await setting('orders.guest_approval', false);
    }
  });
});

describe('order numbers', () => {
  it('are one count without a date, and never the same for two orders at once', async () => {
    const orders = await Promise.all(Array.from({ length: 12 }, () => order('Front Lawn')));
    const numbers = orders.map((o) => Number(o.body['orderNo']));
    expect(new Set(numbers).size).toBe(12);
    for (const n of numbers) expect(n).toBeGreaterThanOrEqual(8_060_001);
  });

  it('continue from the number the owner sets, only ever upwards', async () => {
    const last = Number((await order(null)).body['orderNo']);
    const back = await setting('orders.next_number', last);
    expect(back.was).toBe(last + 1); // Settings shows what comes next
    expect(back.status).toBe(400);
    expect((await setting('orders.next_number', 9_000_001)).status).toBe(200);
    expect((await order(null)).body['orderNo']).toBe('9000001');
    expect((await order(null)).body['orderNo']).toBe('9000002');
  });

  it('a wrong number can be put right before it is used, but never onto a used one', async () => {
    const used = Number((await order(null)).body['orderNo']);
    expect((await setting('orders.next_number', 90_000_010)).status).toBe(200);
    for (const taken of [used - 1, used])
      expect((await setting('orders.next_number', taken)).status).toBe(400);
    expect((await setting('orders.next_number', used + 1)).status).toBe(200);
    expect((await order(null)).body['orderNo']).toBe(String(used + 1));
  });

  it('a change that is refused does not move the count', async () => {
    const used = Number((await order(null)).body['orderNo']);
    const stale = await staff('PATCH', '/settings/orders.next_number', {
      value: used + 5_000,
      expectedVersion: 1,
    });
    expect(stale.status).toBe(409);
    expect((await order(null)).body['orderNo']).toBe(String(used + 1));
  });

  it('numbers from before, which began with the date, do not stand in the way', async () => {
    const used = Number((await order(null)).body['orderNo']);
    await fx.pool.query(
      `INSERT INTO cl.dining_sessions (session_no, business_date, order_type, opened_via, opened_by_user_id, opened_at, status, closed_at, close_reason)
       SELECT '31120023', '2026-12-31', 'takeaway', 'staff', min(id), '2026-12-31T10:00:00Z', 'cancelled', '2026-12-31T11:00:00Z', 'test'
         FROM cl.users`,
    );
    expect((await setting('orders.next_number', 90_000_010)).status).toBe(200);
    expect((await setting('orders.next_number', used + 1)).status).toBe(200);
  });
});
