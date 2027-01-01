import { readFileSync } from 'node:fs';
import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

export interface ShopState {
  owner: { username: string; password: string };
  staff: { username: string; name: string; role: string; pin: string }[];
  password: string;
  codes: string[];
}

/** Test users and one-time codes written by the e2e server (git-ignored). */
export function shop(): ShopState {
  return JSON.parse(
    readFileSync(new URL('../.e2e/state.json', import.meta.url), 'utf8'),
  ) as ShopState;
}

/**
 * A guest's address as a phone or tablet sees it. Browsers trust 127.0.0.1 like HTTPS, but not the
 * shop's address, where they leave out features such as crypto.randomUUID (v1.0.23 was blank there).
 */
export const fromAnotherDevice = (url: string): string => url.replace('//127.0.0.1', '//shop.test');

/** AT-86: no serious or critical WCAG 2.1 A/AA violations on the screen. */
export async function expectAccessible(page: Page, screen: string): Promise<void> {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const serious = result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  expect(serious, `accessibility of ${screen}`).toEqual([]);
}

export async function registerDevice(page: Page, code: string): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Register this device' })).toBeVisible();
  await page.getByLabel('Registration code').fill(code);
  await page.getByRole('button', { name: 'Register device' }).click();
  // A waiter device opens on the waiters' names (Dec 2026); the others on the login page.
  await expect(
    page.getByRole('heading', { name: /^(Log in|Who is (taking orders|using this device)\?)$/ }),
  ).toBeVisible();
}

export async function logIn(page: Page, username: string, password: string): Promise<void> {
  const withPassword = page.getByRole('link', { name: 'Log in with a password instead' });
  await expect(withPassword.or(page.getByLabel('Username')).first()).toBeVisible();
  if (await withPassword.isVisible()) await withPassword.click();
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  // A cashier starts on the till, where the menu is a closed drop-down (Dec 2026).
  await expect(
    page
      .getByRole('navigation', { name: 'Main' })
      .or(page.getByRole('button', { name: '☰ Menu' })),
  ).toBeVisible();
}

/** Opens an area from the side menu, or from the till's drop-down menu. */
export async function openArea(page: Page, name: string): Promise<void> {
  const dropdown = page.getByRole('button', { name: '☰ Menu' });
  if (await dropdown.isVisible()) await dropdown.click();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name }).click();
}

export async function navLabels(page: Page): Promise<string[]> {
  return page.getByRole('navigation', { name: 'Main' }).getByRole('link').allTextContents();
}

/** Settings → "Staff accept guests’ orders first", by the owner logged in on this page. */
export async function staffAcceptFirst(page: Page, on: boolean): Promise<void> {
  const settings = (await (await page.request.get('/api/staff/v1/settings')).json()) as {
    items: { key: string; version: number }[];
  };
  const version = settings.items.find((i) => i.key === 'orders.guest_approval')?.version;
  const res = await page.request.patch('/api/staff/v1/settings/orders.guest_approval', {
    data: { value: on, expectedVersion: version },
    headers: { 'x-cl-request': '1' },
  });
  expect(res.ok(), await res.text()).toBe(true);
}
