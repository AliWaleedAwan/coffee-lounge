/**
 * The owner's requests of Jan 2027 at the till: tips kept apart from sales, service orders
 * without a table, delivery locations, only the bill printing when an order is completed, and
 * no slip for cancelled items.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findLedgerMismatches } from '../../src/modules/ledger/index.ts';
import { buildDayEnd } from '../../src/modules/reports/day-end.ts';
import { identityFixture, OWNER, type Client, type IdentityFixture } from '../support/identity.ts';

let fx: IdentityFixture;
let owner: Client;
let cashier: Client;
let waiter: Client;
let coffee = '';
let shiftId = '';

type Body = Record<string, unknown>;
async function call(
  client: Client,
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  payload?: object,
) {
  const res = await client.call({
    method,
    url: `/api/staff/v1${path}`,
    ...(payload ? { payload } : {}),
    ...(method === 'POST' ? { headers: { 'idempotency-key': randomUUID() } } : {}),
  });
  return { status: res.statusCode, body: res.body ? res.json<Body>() : {} };
}

const lines = (qty: number) => ({ lines: [{ variantId: coffee, qty, modifierOptionIds: [] }] });

/** A takeaway with one coffee (Rs 500), its bill prepared. */
async function preparedBill() {
  const s = await call(cashier, 'POST', '/sessions/takeaway', {});
  await call(cashier, 'POST', `/sessions/${String(s.body['id'])}/rounds`, lines(1));
  const { rows } = await fx.pool.query<{ id: string }>(
    'SELECT id::text FROM cl.invoices WHERE session_id = $1',
    [s.body['id']],
  );
  const invoiceId = rows[0]?.id ?? '';
  const locked = await call(cashier, 'POST', `/invoices/${invoiceId}/lock`, {});
  return {
    sessionId: String(s.body['id']),
    invoiceId,
    lockVersion: Number(locked.body['lockVersion']),
  };
}
const pay = (bill: { invoiceId: string; lockVersion: number }, payment: Body) =>
  call(cashier, 'POST', `/invoices/${bill.invoiceId}/payments`, {
    lockVersion: bill.lockVersion,
    amount: '500',
    ...payment,
  });
const shift = async () =>
  (await call(cashier, 'GET', '/cash-shifts/current')).body['shift'] as Body;

/** What was sent to a printer since `after`, oldest first. */
async function printed(after: string): Promise<string[]> {
  const { rows } = await fx.pool.query<{ document_type: string }>(
    'SELECT document_type FROM cl.print_jobs WHERE id > $1 ORDER BY print_jobs.id',
    [after],
  );
  return rows.map((r) => r.document_type);
}
const lastJob = async () =>
  (
    await fx.pool.query<{ id: string }>(
      'SELECT COALESCE(max(id), 0)::text AS id FROM cl.print_jobs',
    )
  ).rows[0]?.id ?? '0';

beforeAll(async () => {
  fx = await identityFixture({ sessionRole: 'cl_app' });
  owner = await fx.loggedIn(OWNER.username, OWNER.password);
  await fx.addUser('tr-cash', ['cashier']);
  await fx.addUser('tr-waiter', ['waiter']);
  await fx.addUser('tr-owner', ['owner'], { pin: '2468' });
  cashier = await fx.loggedIn('tr-cash');
  waiter = await fx.loggedIn('tr-waiter');
  const cat = await call(owner, 'POST', '/menu/categories', { name: 'Till tests' });
  const item = await call(owner, 'POST', '/menu/items', {
    categoryId: cat.body['id'],
    name: 'Till coffee',
    variants: [{ name: 'Regular', price: '500' }],
  });
  coffee = (item.body['variantIds'] as string[])[0] ?? '';
  const printer = await call(owner, 'POST', '/printers', {
    name: 'The only printer',
    connection: 'tcp',
    address: '127.0.0.1:9',
  });
  await fx.pool.query('UPDATE cl.stations SET printer_id = $1', [printer.body['id']]);
  await fx.pool.query('UPDATE cl.tills SET receipt_printer_id = $1', [printer.body['id']]);
  const s = await call(cashier, 'POST', '/cash-shifts', { openingFloat: '1000' });
  shiftId = String(s.body['shiftId']);
});
afterAll(async () => {
  await fx.close();
});

describe('a tip for the staff', () => {
  it('comes on top of the bill: change, drawer and ledger know it, sales do not', async () => {
    const bill = await preparedBill();
    const short = await pay(bill, { method: 'cash', tendered: '520', tip: '50' });
    expect(short.status).toBe(400);
    expect(String(short.body['detail'])).toContain('less than the amount and the tip');

    const paid = await pay(bill, { method: 'cash', tendered: '1000', tip: '50' });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    expect(paid.body).toMatchObject({ change: '450.00', settled: true, paidTotal: '500.00' });
    const view = await call(cashier, 'GET', `/sessions/${bill.sessionId}/bill`);
    expect(view.body['invoice']).toMatchObject({ total: '500.00', paidTotal: '500.00' });
    expect((view.body['payments'] as Body[])[0]).toMatchObject({ amount: '500.00', tip: '50.00' });

    await pay(await preparedBill(), { method: 'card_manual', tip: '30' });
    // 1000 float + 500 sale + 50 tip lie in the till; the card's tip does not.
    expect(await shift()).toMatchObject({
      cashSales: '500.00',
      expectedCash: '1550.00',
      card: '500.00',
      tips: { cash: '50.00', other: '30.00' },
    });
    const { rows } = await fx.pool.query(
      `SELECT entry_type, direction, channel, amount::text FROM cl.ledger_entries
        WHERE entry_type = 'tip' ORDER BY ledger_entries.id`,
    );
    expect(rows).toEqual([
      { entry_type: 'tip', direction: 'in', channel: 'cash', amount: '50.00' },
      { entry_type: 'tip', direction: 'in', channel: 'card', amount: '30.00' },
    ]);
    expect(await findLedgerMismatches(fx.pool)).toEqual([]);
  });

  it('stands apart from the day’s sales', async () => {
    const { rows } = await fx.pool.query<{ day: string }>(
      'SELECT max(business_date)::text AS day FROM cl.payments',
    );
    const day = await buildDayEnd(fx.pool, rows[0]?.day ?? '');
    expect(day.tips).toBe('80.00');
    expect(day.sales['net_sales']).toBe('1000.00');
    expect(day.payments.reduce((sum, p) => sum + Number(p.collected), 0)).toBe(1000);
  });

  it('moves with its payment when the method is corrected', async () => {
    const bill = await preparedBill();
    const paid = await pay(bill, { method: 'cash', tendered: '520', tip: '20' });
    const before = await shift();
    const stepUp = await call(cashier, 'POST', '/auth/step-up', {
      action: 'payment.correct',
      entityType: 'invoice',
      entityId: bill.invoiceId,
      approverUsername: 'tr-owner',
      approverPin: '2468',
      reason: 'Paid by card',
    });
    const correct = (method: string, extra: Body = {}) =>
      call(cashier, 'POST', `/invoices/${bill.invoiceId}/refunds`, {
        kind: 'method_correction',
        paymentId: paid.body['paymentId'],
        method,
        reason: 'Paid by card',
        stepUpId: stepUp.body['stepUpId'],
        ...extra,
      });
    const done = await correct('card_manual');
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    const after = await shift();
    expect(Number(after['expectedCash'])).toBe(Number(before['expectedCash']) - 520);
    expect(after['tips']).toEqual({ cash: '50.00', other: '50.00' });
    expect(await findLedgerMismatches(fx.pool)).toEqual([]);
  });

  it('can never be changed or removed', async () => {
    await expect(fx.pool.query('UPDATE cl.tips SET amount = 1')).rejects.toThrow();
    await expect(fx.pool.query('DELETE FROM cl.tips')).rejects.toThrow();
    expect((await pay(await preparedBill(), { method: 'card_manual', tip: '-5' })).status).toBe(
      400,
    );
    expect(shiftId).not.toBe('');
  });
});

describe('service: dine-in without a table', () => {
  it('is a dine-in order at a location', async () => {
    const s = await call(cashier, 'POST', '/sessions/service', { location: 'Family Hall' });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    expect(s.body).toMatchObject({ orderType: 'dine_in', tableId: null });
    const sent = await call(cashier, 'POST', `/sessions/${String(s.body['id'])}/rounds`, lines(1));
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    const open = (await call(cashier, 'GET', '/bills')).body['items'] as Body[];
    expect(open.find((b) => b['sessionId'] === s.body['id'])).toMatchObject({
      orderType: 'dine_in',
      tableName: null,
      location: 'Family Hall',
    });
  });

  it('a takeaway or a delivery still never has a table', async () => {
    await expect(
      fx.pool.query(
        `INSERT INTO cl.dining_sessions (session_no, order_type, table_id)
         SELECT 'x', 'takeaway', id FROM cl.dining_tables LIMIT 1`,
      ),
    ).resolves.toMatchObject({ rowCount: 0 });
    const { rows } = await fx.pool.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'session_table_is_dine_in'`,
    );
    expect(rows[0]?.def).toContain('table_id IS NULL');
  });
});

describe('delivery locations', () => {
  it('are the shop’s own list, kept in Settings; a waiter does not need them', async () => {
    const list = (await call(cashier, 'GET', '/delivery-locations')).body['items'] as string[];
    expect(list).toHaveLength(43);
    expect(list).toContain('Shami Street');
    expect((await call(waiter, 'GET', '/delivery-locations')).status).toBe(403);
    const settings = (await call(owner, 'GET', '/settings')).body['items'] as Body[];
    const version = settings.find((x) => x['key'] === 'delivery.locations')?.['version'];
    const saved = await call(owner, 'PATCH', '/settings/delivery.locations', {
      value: [...list, 'New Street'],
      expectedVersion: version,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await call(cashier, 'GET', '/delivery-locations')).body['items']).toContain(
      'New Street',
    );
  });
});

describe('what prints', () => {
  it('sent to the kitchen: the kitchen and the customer slip; cancelling prints nothing', async () => {
    const s = await call(cashier, 'POST', '/sessions/takeaway', {});
    const id = String(s.body['id']);
    const start = await lastJob();
    await call(cashier, 'POST', `/sessions/${id}/rounds`, lines(2));
    expect(await printed(start)).toEqual(['kitchen_ticket', 'order_slip']);
    const { rows } = await fx.pool.query<{ id: string }>(
      `SELECT l.id::text FROM cl.order_lines l JOIN cl.order_rounds r ON r.id = l.round_id WHERE r.session_id = $1`,
      [id],
    );
    const cancelled = await call(cashier, 'POST', `/lines/${rows[0]?.id ?? ''}/cancel`, {
      qty: 2,
      made: false,
      reason: 'Guest left',
    });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBeLessThan(300);
    expect(await printed(start)).toEqual(['kitchen_ticket', 'order_slip']);
  });

  it('completed at the till: only the bill, and the kitchen still sees the order', async () => {
    const s = await call(cashier, 'POST', '/sessions/takeaway', {});
    const id = String(s.body['id']);
    const start = await lastJob();
    const round = await call(cashier, 'POST', `/sessions/${id}/rounds`, {
      ...lines(1),
      printSlips: false,
    });
    expect(round.status, JSON.stringify(round.body)).toBe(201);
    const { rows } = await fx.pool.query<{ id: string }>(
      'SELECT id::text FROM cl.invoices WHERE session_id = $1',
      [id],
    );
    const invoiceId = rows[0]?.id ?? '';
    const locked = await call(cashier, 'POST', `/invoices/${invoiceId}/lock`, {});
    await pay(
      { invoiceId, lockVersion: Number(locked.body['lockVersion']) },
      { method: 'cash', tendered: '500' },
    );
    expect(await printed(start)).toEqual(['receipt']);
    const tickets = await fx.pool.query('SELECT 1 FROM cl.kitchen_tickets WHERE round_id = $1', [
      round.body['id'],
    ]);
    expect(tickets.rowCount).toBe(1);
  });
});

describe('a large order', () => {
  it('takes more than 20 of one item and more than 30 lines, and can be changed and paid', async () => {
    const s = await call(cashier, 'POST', '/sessions/takeaway', {});
    const id = String(s.body['id']);
    const party = await call(cashier, 'POST', `/sessions/${id}/rounds`, {
      lines: [
        ...lines(23).lines,
        ...Array.from({ length: 35 }, (_, i) => ({
          ...lines(1).lines[0],
          notes: `guest ${String(i)}`,
        })),
      ],
    });
    expect(party.status, JSON.stringify(party.body)).toBe(201);
    const { rows } = await fx.pool.query<{ id: string }>(
      `SELECT l.id::text FROM cl.order_lines l JOIN cl.order_rounds r ON r.id = l.round_id
        WHERE r.session_id = $1 AND l.qty = 23`,
      [id],
    );
    const cancelled = await call(cashier, 'POST', `/lines/${rows[0]?.id ?? ''}/cancel`, {
      qty: 21,
      made: false,
      reason: 'fewer guests',
    });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBeLessThan(300);
    const bill = (await call(cashier, 'GET', `/sessions/${id}/bill`)).body['invoice'] as Body;
    expect(bill['total']).toBe(String((2 + 35) * 500) + '.00');
    const { rows: invoices } = await fx.pool.query<{ id: string }>(
      'SELECT id::text FROM cl.invoices WHERE session_id = $1',
      [id],
    );
    const invoiceId = invoices[0]?.id ?? '';
    for (const qty of [0, 1000, 1.5])
      expect((await call(cashier, 'POST', `/sessions/${id}/rounds`, lines(qty))).status).toBe(400);
    const locked = await call(cashier, 'POST', `/invoices/${invoiceId}/lock`, {});
    const paid = await pay(
      { invoiceId, lockVersion: Number(locked.body['lockVersion']) },
      { amount: '18500', method: 'cash', tendered: '20000' },
    );
    expect(paid.body).toMatchObject({ change: '1500.00', settled: true });
  });
});
