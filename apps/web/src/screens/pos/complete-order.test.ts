import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CartLine } from '../../order/cart.ts';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../api/client.ts', async (original) => ({
  ...(await original<typeof import('../../api/client.ts')>()),
  api,
}));
const { completeOrder } = await import('./PosScreen.tsx');

const line: CartLine = {
  key: '1',
  variantId: '7',
  itemName: 'Latte',
  variantName: 'Regular',
  optionIds: [],
  optionNames: [],
  notes: '',
  qty: 1,
  unitPrice: '500.00',
};
const bill = (status: string) => ({
  invoice: { id: '3', status, lockVersion: 2, due: '500.00', paidTotal: '0.00', invoiceNo: null },
  lines: [{}],
  discounts: [],
});
const cash = { method: 'cash', discountPct: '', tendered: '', reference: '' } as const;
const posted = () =>
  api.mock.calls
    .filter(([, o]) => (o as { method?: string } | undefined)?.method === 'POST')
    .map(([path, o]) => [path as string, (o as { body: unknown }).body]);

afterEach(() => {
  api.mockReset();
});

describe('Complete on the cashier screen', () => {
  it('sends new items without slips, then takes the bill and the tip', async () => {
    api.mockImplementation((path: string) =>
      Promise.resolve(
        path.endsWith('/bill') ? bill('locked') : { change: '0.00', invoiceNo: 'I1' },
      ),
    );
    await completeOrder('9', [line], { ...cash, tip: '50' });
    expect(posted()).toEqual([
      ['/sessions/9/rounds', expect.objectContaining({ printSlips: false })],
      [
        '/invoices/3/payments',
        { lockVersion: 2, method: 'cash', amount: '500.00', tip: '50.00', tendered: '550.00' },
      ],
    ]);
  });

  it('after a failed payment the items count as sent, so a retry does not add them twice', async () => {
    const sent = vi.fn();
    api.mockImplementation((path: string) =>
      path.endsWith('/payments')
        ? Promise.reject(new Error('Open a cash shift first'))
        : Promise.resolve(path.endsWith('/bill') ? bill('locked') : {}),
    );
    await expect(completeOrder('9', [line], { ...cash, tip: '' }, sent)).rejects.toThrow(
      'cash shift',
    );
    expect(sent).toHaveBeenCalledOnce();
  });
});
