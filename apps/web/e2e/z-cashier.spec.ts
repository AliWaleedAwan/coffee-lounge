/**
 * The cashier's screen with the shop's own menu (owner's requests, Jan 2027): the whole menu
 * shows without scrolling, a sent order clears the screen, service and delivery orders, a tip,
 * and after payment only the payment method can change. Named to run last: it fills the menu.
 */
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { expectAccessible, logIn, registerDevice, shop } from './support.ts';

const SHOTS = process.env['E2E_SCREENSHOT_DIR'];

async function staffPost(page: Page, path: string, data: object): Promise<Record<string, unknown>> {
  const res = await page.request.post(`/api/staff/v1${path}`, {
    data,
    headers: { 'x-cl-request': '1', 'idempotency-key': crypto.randomUUID() },
  });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as Record<string, unknown>;
}

/** The shop's 29 categories and 195 items (docs/shop-data). */
async function loadShopMenu(page: Page): Promise<void> {
  const rows = readFileSync(
    new URL('../../../docs/shop-data/04_menu_owner.csv', import.meta.url),
    'utf8',
  )
    .trim()
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.split(','));
  const categories = new Map<string, Map<string, { name: string; price: string }[]>>();
  for (const [category = '', item = '', , variant = '', price = ''] of rows) {
    const items = categories.get(category) ?? new Map<string, { name: string; price: string }[]>();
    items.set(item, [...(items.get(item) ?? []), { name: variant, price }]);
    categories.set(category, items);
  }
  for (const [name, items] of categories) {
    const category = await staffPost(page, '/menu/categories', { name });
    await Promise.all(
      [...items].map(([item, variants]) =>
        staffPost(page, '/menu/items', { categoryId: category['id'], name: item, variants }),
      ),
    );
  }
}

/** Nothing on the till reaches past its box, except a long order in the list on the left. */
async function expectNoScrolling(page: Page): Promise<void> {
  const over = await page.evaluate(() =>
    [
      'html',
      '.main',
      '.pos',
      '.pos-head',
      '.pos-menu',
      '.pos-bar',
      '.pos-order',
      '.pos-lines',
    ].flatMap((s) => {
      const el = document.querySelector(s);
      if (!el) return [`${s} missing`];
      const sizes = [el.scrollWidth, el.clientWidth, el.scrollHeight, el.clientHeight] as const;
      return sizes[0] > sizes[1] + 1 || sizes[2] > sizes[3] + 1 ? [`${s} ${sizes.join(' ')}`] : [];
    }),
  );
  expect(over).toEqual([]);
  const tiles = page.locator('.pos-menu .pos-tile');
  const last = await tiles.last().boundingBox();
  const board = await page.locator('.pos-menu').boundingBox();
  expect((last?.y ?? 0) + (last?.height ?? 0)).toBeLessThanOrEqual(
    (board?.y ?? 0) + (board?.height ?? 0) + 1,
  );
}

test('the whole menu on one screen; send, service, delivery, tip, payment method', async ({
  page,
}) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(8_000);
  const s = shop();
  await page.setViewportSize({ width: 1366, height: 768 });
  await registerDevice(page, s.codes[35] ?? '');
  await logIn(page, s.owner.username, s.owner.password);
  await loadShopMenu(page);
  const shift = (await (await page.request.get('/api/staff/v1/cash-shifts/current')).json()) as {
    shift: unknown;
  };
  if (!shift.shift) await staffPost(page, '/cash-shifts', { openingFloat: '1000' });

  await page.goto('/pos');
  const menu = page.getByRole('region', { name: 'All items' });
  await expect(menu.getByRole('button', { name: /^Plain Fries/ })).toBeVisible();
  for (const [width, height] of [
    [1366, 768],
    [1600, 900],
    [1920, 1080],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(200);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/cashier-${String(width)}.png` });
    await expectNoScrolling(page);
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await expectAccessible(page, 'cashier screen');

  // One category alone, in larger boxes, and back.
  await menu.getByRole('button', { name: 'Show only Burger' }).click();
  await expect(page.getByRole('region', { name: 'Burger' })).toBeVisible();
  await page.getByRole('button', { name: 'All items' }).click();

  // Sent to the kitchen: the screen is empty for the next order.
  const order = page.getByRole('region', { name: 'This order' });
  await menu.getByRole('button', { name: /^Plain Fries/ }).click();
  await menu.getByRole('button', { name: /^Plain Fries/ }).click();
  await expect(order).toContainText('Rs 500');
  await expectNoScrolling(page);
  await page.keyboard.press('F8');
  await expect(page.getByText(/^Order \d+ is sent to the kitchen/)).toBeVisible();
  await expect(order.getByRole('row')).toHaveCount(1);
  await expect(page.locator('.pos-order-no')).toContainText('New');
  await expectNoScrolling(page);

  // Service: dine-in at a location, no table. Paid in cash with a tip.
  await page.getByRole('button', { name: 'Service' }).click();
  await page.getByLabel('Location', { exact: true }).selectOption({ index: 1 });
  // More than 20 of one item, which the server once refused ("Some fields are invalid").
  for (let i = 0; i < 23; i += 1) await menu.getByRole('button', { name: /^Plain Fries/ }).click();
  await page.getByLabel('Tip').fill('50');
  await expect(page.locator('.pos-payable')).toHaveText('Rs 5800');
  await page.getByLabel('Paid (cash)').fill('6000');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/cashier-service.png` });
  await page.keyboard.press('F2');
  await expect(page.getByText(/Paid · .*give change Rs 200/)).toBeVisible();
  await expect(page.locator('.pos-order-name')).toContainText('Dine-in');

  // After payment only the payment method can change.
  await page.getByRole('button', { name: 'Change payment method' }).click();
  await expect(page.getByRole('form', { name: 'Correct the payment method' })).toBeVisible();
  await expect(page.getByLabel('It was really paid by')).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/cashier-method.png` });
  await expectAccessible(page, 'change payment method');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Next customer' }).click();

  // Delivery: the customer's details first, the location from the list.
  await page.getByRole('button', { name: 'Delivery', exact: true }).click();
  const details = page.getByRole('dialog', { name: 'Delivery: customer details' });
  await expect(details.getByRole('button', { name: 'Use these details' })).toBeDisabled();
  await details.getByLabel('Phone').fill('0300 1234567');
  await details.getByLabel('Name').fill('Bilal');
  await details
    .getByLabel('Delivery location', { exact: true })
    .selectOption({ label: 'Shami Street' });
  await details.getByLabel('Rider notes (optional)').fill('Ring twice');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/cashier-delivery.png` });
  await expectAccessible(page, 'delivery details');
  await details.getByRole('button', { name: 'Use these details' }).click();
  await expect(page.getByRole('button', { name: 'Bilal · Shami Street' })).toBeVisible();
  await menu.getByRole('button', { name: /^Plain Fries/ }).click();
  await page.keyboard.press('F8');
  await expect(page.getByText(/^Order \d+ is sent to the kitchen/)).toBeVisible();
  await page.keyboard.press('F4');
  const pending = page.getByRole('dialog', { name: /Pending orders/ });
  await expect(pending.getByRole('row', { name: /Delivery · Bilal/ })).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/cashier-pending.png` });
  await pending.getByRole('button', { name: 'Paid' }).click();
  const paidList = page.getByRole('dialog', { name: 'Paid orders' });
  await expect(
    paidList.getByRole('button', { name: /Change payment method/ }).first(),
  ).toBeVisible();
  await page.keyboard.press('Escape');

  // The addresses for phones, where slips print, and the dashboard's shortcuts.
  await page.goto('/devices');
  await expect(page.getByRole('heading', { name: 'Open the app on a phone' })).toBeVisible();
  await expect(page.getByText(/:8080\/self-order|:\d+\/self-order/)).toBeVisible();
  await page.getByText('The phone says “This site can’t be reached”').click();
  await expectAccessible(page, 'devices');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/devices.png` });
  await page.goto('/hardware');
  await expect(page.getByRole('heading', { name: 'Where each slip prints' })).toBeVisible();
  await expect(page.getByRole('row', { name: /^Kitchen slip/ })).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/hardware.png` });
  await page.goto('/operations');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/operations.png` });
  await page.getByRole('link', { name: 'Delivery locations' }).click();
  await expect(page.getByLabel(/Delivery locations/)).toContainText('Shami Street');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/settings-delivery.png` });
  await page.goto('/operations');
  await page.getByRole('link', { name: 'Add a category' }).click();
  await expect(page.getByLabel('New category')).toBeFocused();
  await page.getByLabel('Find an item or category').fill('plain fries');
  await expect(page.getByRole('button', { name: /^Edit/ })).toHaveCount(1);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/menu.png` });
});
