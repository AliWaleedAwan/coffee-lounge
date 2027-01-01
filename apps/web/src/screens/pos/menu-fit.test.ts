import { describe, expect, it } from 'vitest';
import { fitMenu, GAP, HEADING, type MenuFit } from './menu-fit.ts';

/** The shop's menu: 29 categories with 195 items. */
const SHOP = [
  10, 6, 3, 5, 8, 5, 4, 10, 4, 4, 4, 6, 5, 11, 10, 3, 24, 13, 4, 6, 2, 9, 2, 1, 12, 4, 9, 1, 10,
];

const heightOf = (fit: MenuFit): number =>
  fit.rows.reduce((sum, r) => sum + HEADING + GAP + r.lines * (fit.tileHeight + GAP), 0) +
  (fit.rows.length - 1) * GAP;

describe('the whole menu on the cashier screen', () => {
  it.each([
    ['1366 × 768', 1040, 604],
    ['1600 × 900', 1270, 736],
    ['1920 × 1080', 1590, 916],
  ])('the shop menu fits %s without scrolling', (_, width, height) => {
    const fit = fitMenu(SHOP, width, height);
    expect(fit.fits).toBe(true);
    expect(heightOf(fit)).toBeLessThanOrEqual(height);
    for (const row of fit.rows) expect(width / row.columns).toBeGreaterThanOrEqual(52);
  });

  it('keeps every category once, in order, with room for all its items', () => {
    const fit = fitMenu(SHOP, 1040, 604);
    const groups = fit.rows.flatMap((r) => r.groups.map((g) => ({ ...g, lines: r.lines })));
    expect(groups.map((g) => g.index)).toEqual(SHOP.map((_, i) => i));
    for (const g of groups) expect(g.columns * g.lines).toBeGreaterThanOrEqual(SHOP[g.index] ?? 0);
  });

  it('a short menu is one row: names first, items beneath, in large boxes', () => {
    const fit = fitMenu([4, 6, 5, 3], 1040, 604);
    expect(fit.rows).toHaveLength(1);
    expect(fit.tileHeight).toBeGreaterThan(50);
  });

  it('ten more categories still fit a small screen with a message above', () => {
    const fit = fitMenu([...SHOP, 1, 2, 3, 1, 4, 2, 1, 3, 2, 2], 1057, 545);
    expect(fit.fits).toBe(true);
    expect(heightOf(fit)).toBeLessThanOrEqual(545);
    expect(fit.tileHeight).toBeGreaterThanOrEqual(24);
  });

  it('a screen too small scrolls up and down, never sideways', () => {
    const fit = fitMenu(SHOP, 400, 300);
    expect(fit.fits).toBe(false);
    for (const row of fit.rows) expect(400 / row.columns).toBeGreaterThanOrEqual(52);
  });

  it('an empty menu has no rows', () => {
    expect(fitMenu([], 1000, 600).rows).toEqual([]);
  });
});
