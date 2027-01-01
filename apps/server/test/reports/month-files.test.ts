/**
 * The day-wise files through the API (owner's request, Dec 2026): a day of trading, the button
 * pressed in the middle of the day and again later, the next day, a reversed purchase, a lost
 * file, an old copy, no folder, and who may do it. The file's totals are the reports' totals.
 */
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Decimal } from '@cl/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { monthFileTable, MONTH_FILES } from '../../src/modules/reports/month-files.ts';
import { addDays } from '../../src/modules/reports/periods.ts';
import { businessDateOf } from '../../src/platform/settings.ts';
import { identityFixture, OWNER, type Client, type IdentityFixture } from '../support/identity.ts';
import { TradingShop } from '../support/trading.ts';

type Body = Record<string, unknown>;
let fx: IdentityFixture;
let owner: Client;
let manager: Client;
let shop: TradingShop;
let folder = '';
let day = '';
const start = new Date();
let clock = start;

const call = async (c: Client, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) => {
  const res = await c.call({ method, url: `/api/staff/v1${url}`, ...(payload ? { payload } : {}) });
  return res;
};
const setFolder = async (key: string, value: string) => {
  const { rows } = await fx.pool.query<{ version: number }>(
    'SELECT version FROM cl.system_settings WHERE key = $1',
    [key],
  );
  return call(owner, 'PATCH', `/settings/${key}`, {
    value,
    expectedVersion: rows[0]?.version,
  });
};
const update = async (key: string) => {
  const res = await call(owner, 'POST', `/reports/month-files/${key}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<{ sheet: string; date: string; written: string[]; kept: string[] }>();
};
async function row(key: string, date: string): Promise<Record<string, string | null>> {
  const file = MONTH_FILES.find((f) => f.key === key);
  if (!file) throw new Error(key);
  const table = await monthFileTable(fx.pool, file, date.slice(0, 7));
  const values = table.rows.find((r) => r.date === date)?.values ?? [];
  return Object.fromEntries(table.headings.map((h, i) => [h, values[i] ?? null]));
}
async function netSales(date: string): Promise<string> {
  const res = await call(owner, 'GET', `/reports/sales-by-day?from=${date}&to=${date}`);
  return new Decimal(String((res.json<Body>()['totals'] as Body)['net_sales'])).toString();
}

beforeAll(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'cl-month-'));
  fx = await identityFixture({ sessionRole: 'cl_app', now: () => clock });
  owner = await fx.loggedIn(OWNER.username, OWNER.password);
  await fx.addUser('mf-cash', ['cashier']);
  await fx.addUser('mf-partner', ['owner'], { pin: '1357' });
  await fx.addUser('mf-mgr', ['manager']);
  manager = await fx.loggedIn('mf-mgr');
  day = await businessDateOf(fx.pool, clock);
  shop = new TradingShop(
    fx,
    owner,
    await fx.loggedIn('mf-cash'),
    { username: 'mf-partner', pin: '1357' },
    'MF',
  );
  await shop.setUp();
  await shop.openShift();
}, 300_000);
afterAll(async () => {
  await fx.close();
  await rm(folder, { recursive: true, force: true });
});

describe('the day-wise files', () => {
  it('need a folder the server can write in', async () => {
    const none = await call(owner, 'POST', '/reports/month-files/category-sale');
    expect(none.statusCode).toBe(400);
    expect(none.json<Body>()['detail']).toMatch(/Choose a folder/);
    await writeFile(path.join(folder, 'a-file'), '');
    const blocked = await setFolder('reports.sale_folder', path.join(folder, 'a-file', 'in'));
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json<Body>()['detail']).toMatch(/cannot write/);
    expect((await setFolder('reports.sale_folder', 'reports')).statusCode).toBe(400);
    for (const kind of ['sale', 'purchase'])
      expect(
        (await setFolder(`reports.${kind}_folder`, path.join(folder, 'Reports'))).statusCode,
      ).toBe(200);
    expect(await readdir(path.join(folder, 'Reports'))).toEqual([]); // the trial left nothing
  });

  it('write today in the middle of the day and bring the same row up to date later', async () => {
    await shop.sale(2, 'cash');
    const first = await update('category-sale');
    expect(first).toMatchObject({ date: day, kept: [] });
    expect(first.written.at(-1)).toBe(day);
    expect(await row('category-sale', day)).toMatchObject({
      'MF menu': '900',
      'Total sale': '900',
    });

    await shop.sale(1, 'card_manual', 'jazzcash', { discountPercent: 10 });
    const refunded = await shop.sale(1, 'cash');
    await shop.refund(refunded, 100);
    await shop.receive(1, 300, 'cash');
    const again = await update('category-sale');
    expect(again.written).toEqual([day]); // only today is read again
    const now = await row('category-sale', day);
    expect(now).toMatchObject({ 'MF menu': '1800', Sale: '1800', Purchase: '300' });
    expect(now['Total sale']).toBe(await netSales(day));
    expect(now['Profit']).toBe(new Decimal(await netSales(day)).minus(300).toString());

    await update('item-sale');
    expect(await row('item-sale', day)).toMatchObject({ 'MF coffee': '1800' });
    await update('category-purchase');
    expect(await row('category-purchase', day)).toMatchObject({ Mixed: '300', Total: '300' });
    await update('item-purchase');
    expect(await row('item-purchase', day)).toMatchObject({ 'MF milk': '300', Total: '300' });
  });

  it('agree with the purchase reports by day, category and item', async () => {
    for (const by of ['day', 'category', 'item']) {
      const res = await call(owner, 'GET', `/reports/purchases-by-${by}?from=${day}&to=${day}`);
      expect(res.statusCode, res.body).toBe(200);
      expect((res.json<Body>()['totals'] as Body)['cost'], by).toBe('300.00');
    }
  });

  it('list every category in use, also one added later and without a figure', async () => {
    const made = [
      await call(owner, 'POST', '/menu/categories', { name: 'MF desserts' }),
      await call(owner, 'POST', '/inventory/items', {
        sku: 'MF-CHEESE',
        name: 'MF cheese',
        category: 'Dairy',
        baseUom: 'g',
      }),
    ];
    for (const res of made) expect(res.statusCode, res.body).toBe(201);
    await update('category-sale');
    expect(await row('category-sale', day)).toMatchObject({
      'MF menu': '1800',
      'MF desserts': '0',
    });
    await update('category-purchase');
    expect(await row('category-purchase', day)).toMatchObject({ Mixed: '300', Dairy: '0' });

    const listed = async (key: string, filter = '') => {
      const res = await call(owner, 'GET', `/reports/${key}?from=${day}&to=${day}${filter}`);
      expect(res.statusCode, res.body).toBe(200);
      return res.json<{ rows: Body[] }>().rows.map((r) => r['category']);
    };
    expect(await listed('sales-by-category')).toEqual(['MF menu', 'MF desserts']);
    expect(await listed('purchases-by-category')).toEqual(['Mixed', 'Dairy']);
    expect(await listed('purchases-by-category', '&stockCategory=dairy')).toEqual(['Dairy']);
    const mixed = await call(
      owner,
      'GET',
      `/reports/purchases-by-category?from=${day}&to=${day}&stockCategory=Mixed`,
    );
    expect((mixed.json<Body>()['totals'] as Body)['cost']).toBe('300.00');
  });

  it('two presses at once both succeed and leave one good file', async () => {
    const both = await Promise.all([update('category-sale'), update('category-sale')]);
    expect(both.map((b) => b.written)).toEqual([[day], [day]]);
    expect(await row('category-sale', day)).toMatchObject({ Sale: '1800' });
    const names = await readdir(path.join(folder, 'Reports'));
    expect(names.filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('finish yesterday on the next day, and correct it when its purchase is reversed', async () => {
    const receipt = await shop.receive(1, 250, 'cash');
    clock = new Date(start.getTime() + 24 * 3600 * 1000);
    const next = addDays(day, 1);
    expect((await update('category-purchase')).written).toEqual([day, next]);
    expect(await row('category-purchase', day)).toMatchObject({ Total: '550' });

    expect(await shop.reverseReceipt(receipt)).toBe(true);
    expect((await update('category-purchase')).written).toEqual([day, next]);
    expect(await row('category-purchase', day)).toMatchObject({ Total: '300' });
  });

  it('fill a lost file again from what was written', async () => {
    const file = path.join(folder, 'Reports', 'Items Wise Purchase Details.xlsx');
    await rm(file);
    await update('category-purchase');
    expect(await row('category-purchase', day)).toMatchObject({ Total: '300' });
  });

  it('leave a file alone that is not an Excel file', async () => {
    const file = path.join(folder, 'Reports', 'Each Item Sale Details.xlsx');
    await writeFile(file, 'not excel');
    const res = await call(owner, 'POST', '/reports/month-files/item-sale');
    expect(res.statusCode).toBe(400);
    expect(res.json<Body>()['detail']).toMatch(/was not changed/);
  });

  it('download as Excel and PDF, are listed and audited', async () => {
    const list = (await call(owner, 'GET', '/reports/month-files')).json<{ items: Body[] }>();
    expect(list.items.map((i) => i['key'])).toEqual(MONTH_FILES.map((f) => f.key));
    const url = '/reports/month-files/category-sale/file';
    const xlsx = await call(owner, 'GET', `${url}?format=xlsx`);
    expect(xlsx.rawPayload.subarray(0, 2).toString()).toBe('PK');
    const pdf = await call(owner, 'GET', `${url}?format=pdf&month=${day.slice(0, 7)}`);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await call(owner, 'GET', `${url}?format=pdf&month=2020-01`)).statusCode).toBe(404);
    const { rows } = await fx.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM cl.audit_events WHERE action = 'report.month_file_update'`,
    );
    expect(rows[0]?.n).toBeGreaterThan(5);
  });

  it('are refused without the permissions', async () => {
    for (const [method, url] of [
      ['GET', '/reports/month-files'],
      ['POST', '/reports/month-files/category-sale'],
      ['GET', '/reports/month-files/category-sale/file?format=xlsx'],
    ] as const)
      expect((await call(manager, method, url)).statusCode, url).toBe(403);
  });
});
