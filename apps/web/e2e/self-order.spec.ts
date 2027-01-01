/**
 * The shop's own order screen (owner's request, Jan 2027): anyone orders on it without a login,
 * the kitchen has the order at once, and nothing is left on the screen for the next person.
 */
import { expect, test } from '@playwright/test';
import {
  expectAccessible,
  fromAnotherDevice,
  logIn,
  registerDevice,
  shop,
  staffAcceptFirst,
} from './support.ts';

// The next specs want staff to accept guests' orders, also when this one fails.
test.afterEach(async ({ page }) => {
  await staffAcceptFirst(page, true);
});

const SHOTS = process.env['E2E_SCREENSHOT_DIR'];

test('an order without a login: location, items, order number, next person', async ({
  page,
  browser,
}) => {
  const s = shop();
  await registerDevice(page, s.codes[34] ?? '');
  await logIn(page, s.owner.username, s.owner.password);
  await staffAcceptFirst(page, false);
  const post = async (path: string, data: object) => {
    const res = await page.request.post(`/api/staff/v1${path}`, {
      data,
      headers: { 'x-cl-request': '1', 'idempotency-key': crypto.randomUUID() },
    });
    expect(res.ok(), await res.text()).toBe(true);
    return (await res.json()) as Record<string, unknown>;
  };
  const cat = await post('/menu/categories', { name: 'Order screen' });
  await post('/menu/items', {
    categoryId: cat['id'],
    name: 'Saffron latte',
    variants: [{ name: 'Regular', price: '600' }],
  });

  // The owner finds the address on Tables & QR codes.
  await page.goto('/floor');
  await page.getByRole('tab', { name: 'Tables & QR codes' }).click();
  const address = page.getByText(/\/self-order$/).first();
  await expect(address).toBeVisible();
  const url = (await address.textContent())?.trim() ?? '';

  const tablet = await browser.newContext({
    viewport: { width: 1024, height: 768 },
    hasTouch: true,
  });
  const screen = await tablet.newPage();
  await screen.clock.install();
  await screen.goto(fromAnotherDevice(url));
  expect(await screen.evaluate(() => window.isSecureContext)).toBe(false); // as on a real tablet
  await expect(screen.getByRole('heading', { name: /^Welcome to/ })).toBeVisible();
  const start = screen.getByRole('button', { name: 'Start order' });
  await screen.getByLabel('Name').fill('Hamza');
  await screen.getByLabel('Mobile number').fill('0300 12345');
  await start.click();
  await expect(screen.getByText(/Enter an 11-digit mobile number/)).toBeVisible();
  await expect(screen.getByText('Choose your location', { exact: true }).last()).toBeVisible();
  await expect(screen.getByLabel('Mobile number')).toBeFocused(); // the first mistake
  await expectAccessible(screen, 'welcome, with what is missing');
  await screen.getByLabel('Mobile number').fill('0300 1234567');
  await screen.getByLabel('Location').selectOption('Gazebo Two');
  if (SHOTS) await screen.screenshot({ path: `${SHOTS}/self-order-welcome.png` });
  await start.click();
  await expect(screen.getByRole('heading', { name: 'Order here' })).toBeVisible();
  await expect(screen.getByText('Hamza · Gazebo Two')).toBeVisible();
  await screen.getByRole('tab', { name: 'Order screen' }).click();
  await screen.getByRole('button', { name: /^Saffron latte/ }).click();
  await screen.getByRole('button', { name: /^Add/ }).click();
  await expectAccessible(screen, 'order screen');
  if (SHOTS) await screen.screenshot({ path: `${SHOTS}/self-order.png` });
  // Nobody touches it for 3 minutes: it asks first, and an answer keeps the order.
  await screen.clock.fastForward('03:01');
  await expect(screen.getByRole('alert')).toContainText('Are you still there?');
  await expectAccessible(screen, 'are you still there');
  if (SHOTS) await screen.screenshot({ path: `${SHOTS}/self-order-asking.png` });
  await screen.getByRole('button', { name: 'I am still here' }).click();
  await expect(screen.getByRole('alert')).toBeHidden();
  await screen.clock.fastForward('00:40');
  await expect(screen.getByText('Hamza · Gazebo Two')).toBeVisible();
  const view = screen.getByRole('button', { name: /View order/ });
  if (await view.isVisible()) await view.click();
  await screen.getByRole('button', { name: 'Place order' }).click();
  await expect(screen.getByRole('heading', { name: 'Thank you!' })).toBeVisible();
  await expectAccessible(screen, 'order number');
  if (SHOTS) await screen.screenshot({ path: `${SHOTS}/self-order-done.png` });
  const orderNo = (await screen.locator('.self-order-number').textContent()) ?? '';
  expect(orderNo).toMatch(/^\d{7}$/);

  const pickup = (await (await page.request.get('/api/staff/v1/pickup')).json()) as {
    tickets: { ticketNo: string; where: string }[];
  };
  expect(pickup.tickets.find((t) => t.ticketNo === orderNo)?.where).toContain('Gazebo Two');

  // The number stays when asked to, and otherwise goes away for the next person.
  await screen.clock.fastForward('00:31');
  await screen.getByRole('button', { name: 'Keep it on the screen' }).click();
  await screen.clock.fastForward('00:25');
  await expect(screen.getByText(orderNo)).toBeVisible();
  await screen.clock.fastForward('00:10');
  await expect(screen.getByText('This order number goes away in 30 seconds.')).toBeVisible();
  await screen.clock.fastForward('00:31');
  await expect(screen.getByRole('heading', { name: /^Welcome to/ })).toBeVisible();
  await expect(screen.getByLabel('Name')).toHaveValue('');
  await expect(screen.getByLabel('Mobile number')).toHaveValue('');
  await expect(screen.getByLabel('Location')).toHaveValue('');
  await expect(screen.getByRole('button', { name: /View order/ })).toBeHidden();
  expect(await tablet.cookies()).toEqual([]);

  await tablet.close();
});
