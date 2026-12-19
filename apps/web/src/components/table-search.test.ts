import { describe, expect, it } from 'vitest';
import { rowMatches } from './TableSearch.tsx';

describe('rowMatches', () => {
  it('matches every word in any order, ignoring case', () => {
    expect(rowMatches('Open the cash drawer by hand (drawer.open)', 'DRAWER hand')).toBe(true);
    expect(rowMatches('Expenses (expenses.manage)', 'drawer')).toBe(false);
    expect(rowMatches('anything', '  ')).toBe(true);
  });
});
