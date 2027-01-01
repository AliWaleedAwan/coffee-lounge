/**
 * Golden outputs of the printed documents (TEST_PLAN.md AT-83, AT-84). Each document is
 * rendered to ESC/POS, decoded the way a printer would print it, and compared with the
 * reviewed text in ./golden. After an intended layout change:
 *   UPDATE_GOLDEN=1 corepack pnpm exec vitest run --project server apps/server/test/printing
 * and review the diff of the .txt files (input I-5: the owner reviews them).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  renderDayEnd,
  renderReceipt,
  renderRefundSlip,
  renderShiftReport,
  renderTestPage,
  type DayEndPrintData,
  type PrintOptions,
  type ReceiptData,
  type RefundSlipData,
  type ShiftReportData,
} from '../../src/modules/printing/documents.ts';
import { DotCanvas, type OutlineFont } from '../../src/modules/printing/glyphs.ts';
import {
  drawSlip,
  renderSlip,
  slipClock,
  type SlipData,
} from '../../src/modules/printing/slips.ts';
import { toPrintable, trimRows, wrap } from '../../src/modules/printing/escpos.ts';
import { decodeEscPos } from '../support/escpos/decoder.ts';

const GOLDEN = new URL('./golden/', import.meta.url);
const AT = new Date('2026-10-19T09:02:00Z'); // 14:02 in Karachi
const options: PrintOptions = { width: 48, canCut: true, copyNo: 1, timeZone: 'Asia/Karachi' };

function golden(name: string, bytes: Buffer): string {
  const decoded = decodeEscPos(bytes);
  expect(decoded.unknown, `${name}: unknown commands`).toEqual([]);
  expect(decoded.drawerKicks, `${name}: no drawer (D-03)`).toBe(0);
  const file = new URL(`${name}.txt`, GOLDEN);
  if (process.env['UPDATE_GOLDEN'] === '1' || !existsSync(file)) {
    mkdirSync(GOLDEN, { recursive: true });
    writeFileSync(file, `${decoded.text}\n`);
  }
  expect(`${decoded.text}\n`, `${name} differs from its golden file`).toBe(
    readFileSync(file, 'utf8'),
  );
  return decoded.text;
}

const slip: SlipData = {
  audience: 'kitchen',
  shop: {
    name: 'Coffee Lounge',
    addressLine: 'Near Engineers Centre Officers Mess',
    phone: '0300 0000000',
  },
  orderNo: '8060001',
  at: AT,
  where: 'T5 · Family Hall',
  change: null,
  lines: [
    {
      qty: 2,
      item: 'Cappuccino',
      variant: 'Regular',
      modifiers: ['Oat milk', 'Extra shot'],
      notes: 'less foam, very hot',
    },
    { qty: 1, item: 'Club Sandwich', variant: 'Regular', modifiers: [], notes: null },
    {
      qty: 1,
      item: 'Chocolate fudge brownie with extra walnuts and salted caramel',
      variant: 'Slice',
      modifiers: [],
      notes: 'Please cut into four pieces for the children at the table, thank you very much',
    },
  ],
};

const receipt: ReceiptData = {
  shop: { name: 'Coffee Lounge', addressLine: '12 Main Boulevard, Gulberg', phone: '0300 0000000' },
  invoiceNo: 'INV-2026-000123',
  where: 'Table: T5',
  at: AT,
  cashier: 'Ali',
  lines: [
    {
      qty: 2,
      name: 'Cappuccino Regular',
      amount: '1300.00',
      modifiers: [{ name: 'Oat milk ×2', amount: '300.00' }],
    },
    { qty: 1, name: 'Club Sandwich', amount: '950.00', modifiers: [] },
    {
      qty: 12,
      name: 'Chocolate chip cookie with a very long name indeed',
      amount: '3000.00',
      modifiers: [],
    },
  ],
  subtotal: '5550.00',
  discounts: [{ label: 'Discount (Staff 10%)', amount: '555.00' }],
  rounding: '0.00',
  total: '4995.00',
  payments: [{ label: 'Cash', amount: '5000.00' }],
  change: '5.00',
  delivery: null,
  footer: 'Thank you — see you again!',
};

/** Decimal amounts like 650.00 or 1,300.00, and the currency marker. */
const MONEY = /(\bRs\b)|(\d[\d,]*\.\d{2}\b)/;

describe('the two slips of an order (AT-83, AT-99; owner, Jan 2027)', () => {
  const text = (s: SlipData, o = options) => renderSlip(s, o, 'text');

  it('kitchen and customer: the same order, never a price', () => {
    const kitchen = golden('slip-kitchen', text(slip));
    const customer = golden('slip-customer', text({ ...slip, audience: 'customer' }));
    expect(kitchen).toContain('For Kitchen Only');
    expect(customer).toContain('For Customer Only');
    for (const t of [kitchen, customer]) {
      expect(t).toMatch(/^Order No: 8060001 +19\/10\/2026$/m);
      expect(t).toContain('02:02:00PM');
      expect(t).toContain('Location: T5 · Family Hall');
      expect(t).toMatch(/^Club Sandwich +1$/m);
      expect(t).toContain('Your Order will be served Shortly!');
      expect(t).not.toMatch(MONEY);
      for (const line of t.split('\n')) expect(line.length).toBeLessThanOrEqual(48);
    }
  });

  it('added items, corrections, cancelled orders and reprints say so', () => {
    const added = golden('slip-addition', text({ ...slip, change: 'addition' }));
    expect(added).toContain('*** ADDED TO ORDER ***');
    const correction = golden(
      'slip-correction',
      text({ ...slip, change: 'correction', lines: slip.lines.slice(0, 1) }),
    );
    expect(correction).toContain('*** CORRECTION ***');
    expect(correction).toMatch(/^CANCEL Cappuccino +2$/m);
    const cancelled = golden('slip-void', text({ ...slip, change: 'void' }));
    expect(cancelled).toContain('*** ORDER CANCELLED ***');
    // Nothing is served shortly when it was taken off.
    for (const t of [correction, cancelled]) expect(t).not.toContain('served');
    const reprint = golden('slip-reprint', text(slip, { ...options, copyNo: 2 }));
    expect(reprint.split('\n')[0]).toBe('*** REPRINT #2 ***');
    for (const t of [added, correction, cancelled, reprint]) expect(t).not.toMatch(MONEY);
  });

  it('58 mm paper (32 characters)', () => {
    const t = golden('slip-58mm', text({ ...slip, where: 'Takeaway' }, { ...options, width: 32 }));
    for (const line of t.split('\n')) expect(line.length).toBeLessThanOrEqual(32);
  });

  it('writes noon and midnight as a clock does', () => {
    const at = (utc: string) => slipClock(new Date(utc), 'Asia/Karachi');
    expect(at('2026-12-28T18:47:59Z')).toEqual({ date: '28/12/2026', time: '11:47:59PM' });
    expect(at('2026-12-28T19:00:05Z')).toEqual({ date: '29/12/2026', time: '12:00:05AM' });
    expect(at('2026-12-28T07:00:05Z').time).toBe('12:00:05PM');
  });

  describe('as a picture', () => {
    /** Every letter is a box half as wide as it is tall, with a square hole: no real font needed. */
    const box: OutlineFont = {
      unitsPerEm: 1000,
      glyphsForString: (t) =>
        Array.from(t).map((ch) => ({
          advanceWidth: 500,
          path: {
            commands:
              ch.trim() === ''
                ? []
                : [
                    ...ring([50, 0], [50, 700], [450, 700], [450, 0]),
                    ...ring([150, 100], [350, 100], [350, 600], [150, 600]),
                  ],
          },
        })),
    };
    function ring(...points: [number, number][]) {
      return [
        ...points.map((args, i) => ({
          command: i === 0 ? ('moveTo' as const) : ('lineTo' as const),
          args,
        })),
        { command: 'closePath' as const, args: [] },
      ];
    }
    const fonts = { regular: box, bold: box, title: box };

    it('fills an outline and leaves its hole white', () => {
      const c = new DotCanvas(64);
      c.text(box, 40, 0, 40, 'o');
      expect(c.isBlack(3, 30)).toBe(true); // the left stem
      expect(c.isBlack(10, 26)).toBe(false); // the hole
      expect(c.isBlack(30, 26)).toBe(false); // outside
    });

    it('goes to the printer in low bands that add up to the slip', () => {
      const bytes = renderSlip(slip, options, 'picture', fonts);
      const { height } = drawSlip(slip, options, fonts);
      let rows = 0;
      let i = 5; // after the start codes
      while (bytes[i] === 0x1d && bytes[i + 1] === 0x76) {
        const across = (bytes[i + 4] ?? 0) + (bytes[i + 5] ?? 0) * 256;
        const down = (bytes[i + 6] ?? 0) + (bytes[i + 7] ?? 0) * 256;
        expect(across).toBe(72); // 576 dots
        expect(down).toBeLessThanOrEqual(64);
        rows += down;
        i += 8 + across * down;
      }
      expect(rows).toBe(height);
      expect([...bytes.subarray(i)]).toEqual([0x1b, 0x4a, 80, 0x1d, 0x56, 66, 3]); // white paper, the cut
    });

    it('prints plain text when a font is damaged', () => {
      const broken: OutlineFont = {
        unitsPerEm: 1000,
        glyphsForString: () => {
          throw new RangeError('Offset is outside the bounds of the DataView');
        },
      };
      const damaged = { regular: broken, bold: broken, title: broken };
      expect(renderSlip(slip, options, 'picture', damaged)).toEqual(text(slip));
    });

    it('is longer for more items, and never wider than the paper', () => {
      const one = drawSlip({ ...slip, lines: slip.lines.slice(1, 2) }, options, fonts);
      expect(drawSlip(slip, options, fonts).height).toBeGreaterThan(one.height);
      expect(drawSlip(slip, { ...options, width: 32 }, fonts).width).toBe(384);
    });
  });
});

describe('receipt (AT-84)', () => {
  it('every line fits in 48 characters and amounts line up on the right', () => {
    const text = golden('receipt', renderReceipt(receipt, options));
    const lines = text.split('\n');
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(48);
    for (const line of lines.filter((l) => /\d\.\d{2}$/.test(l)))
      expect(line.length, line).toBe(48);
    expect(text).toContain('TOTAL');
    expect(text).toMatch(/Rs 4,995\.00$/m);
  });

  it('a hundred of one item keeps its space and fits the paper', () => {
    const first = receipt.lines[0];
    if (!first) throw new Error('no line');
    const many = { ...receipt, lines: [{ ...first, qty: 100, name: 'Seekh Kabab '.repeat(6) }] };
    const { text } = decodeEscPos(renderReceipt(many, options));
    expect(text).toContain('100 Seekh Kabab');
    for (const line of text.split('\n')) expect(line.length).toBeLessThanOrEqual(48);
  });

  it('a guest with no discount: their details, and no subtotal, discount or rounding lines', () => {
    const text = golden(
      'receipt-customer',
      renderReceipt(
        {
          ...receipt,
          discounts: [],
          subtotal: receipt.subtotal,
          total: receipt.subtotal,
          rounding: '0.00',
          customer: ['Guest name', '0300 0000000', 'Location: Family Hall'],
        },
        options,
      ),
    );
    expect(text).toContain('Customer\nGuest name\n0300 0000000\nLocation: Family Hall');
    expect(text).not.toMatch(/Subtotal|Discount|Rounding/);
    for (const line of text.split('\n')) expect(line.length).toBeLessThanOrEqual(48);
  });

  it('a tip stands under the total, which stays the bill’s', () => {
    const text = golden(
      'receipt-tip',
      renderReceipt({ ...receipt, tip: '100.00', change: null }, options),
    );
    expect(text).toMatch(/^TOTAL +Rs 4,995\.00\nTip +100\.00\nCash/m);
  });

  it('a reprint is labelled', () => {
    const text = golden('receipt-reprint', renderReceipt(receipt, { ...options, copyNo: 3 }));
    expect(text.split('\n')[0]).toBe('*** REPRINT #3 ***');
  });
});

const shift: ShiftReportData = {
  shiftId: '12',
  till: 'Counter',
  cashier: 'Ali',
  openedAt: new Date('2026-10-19T04:00:00Z'), // 09:00 in Karachi
  closedAt: new Date('2026-10-19T12:05:00Z'),
  closedBy: 'Ali',
  openingFloat: '5000.00',
  cashSales: '41620.00',
  cashRefunds: '0.00',
  paidIn: '0.00',
  paidOut: '1200.00',
  expectedCash: '45420.00',
  countedCash: '45350.00',
  variance: '-70.00',
  varianceReason: 'Change given twice to table 4, guest returned only part of it',
  approvedBy: 'Sara',
  status: 'approved',
  tips: { cash: '0.00', other: '0.00' },
  card: '28450.00',
  transfers: [
    { label: 'JazzCash', amount: '6300.00' },
    { label: 'Easypaisa', amount: '2100.00' },
    { label: 'Bank transfer', amount: '0.00' },
  ],
  movements: [{ kind: 'paid_out', amount: '1200.00', reason: 'Milk top-up, receipt kept' }],
};

describe('cash shift report (step 3.8)', () => {
  it('float, sales, movements, expected, counted, variance and the slips to check', () => {
    const text = golden('shift-report', renderShiftReport(shift, options));
    expect(text).toContain('Variance approved by Sara.');
    for (const line of text.split('\n')) expect(line.length).toBeLessThanOrEqual(48);
  });

  it('tips are the staff’s: cash in the till, the others beside the slips', () => {
    const text = golden(
      'shift-report-tips',
      renderShiftReport({ ...shift, tips: { cash: '300.00', other: '150.00' } }, options),
    );
    expect(text).toMatch(/^Cash tips \(staff\) +300\.00$/m);
    expect(text).toMatch(/^Tips by card or transfer +150\.00$/m);
  });
});

const refund: RefundSlipData = {
  shop: { name: 'Coffee Lounge', addressLine: '12 Main Boulevard, Gulberg', phone: '0300 0000000' },
  refundNo: 'RF-2026-00007',
  kind: 'refund',
  invoiceNo: 'INV-2026-000123',
  where: 'Table: T5',
  at: AT,
  lines: [{ qty: 1, name: 'Cappuccino Regular', amount: '650.00' }],
  amount: '650.00',
  method: 'Card ref 482910',
  previousMethod: null,
  reason: 'Wrong milk, guest did not drink it',
  requestedBy: 'Ali',
  approvedBy: 'Owner',
};

describe('refund slip (step 5.2)', () => {
  it('refund number, invoice, lines and amount, method, reason and approver', () => {
    const text = golden('refund-slip', renderRefundSlip(refund, options));
    expect(text).toContain('RF-2026-00007');
    expect(text).toContain('Invoice: INV-2026-000123');
    for (const line of text.split('\n')) expect(line.length).toBeLessThanOrEqual(48);
  });

  it('a payment-method correction says what it was and what it is', () => {
    const text = golden(
      'refund-slip-correction',
      renderRefundSlip(
        {
          ...refund,
          refundNo: 'RF-2026-00008',
          kind: 'method_correction',
          lines: [],
          amount: '4995.00',
          method: 'Card ref 112233',
          previousMethod: 'Cash',
          reason: 'Paid by card, recorded as cash by mistake',
        },
        options,
      ),
    );
    expect(text).toContain('PAYMENT CORRECTED');
    expect(text).not.toContain('signature');
  });
});

const dayEnd: DayEndPrintData = {
  date: '2026-10-19',
  generatedAt: new Date('2026-10-19T23:25:00Z'), // 04:25 next morning in Karachi
  sales: {
    orders: 42,
    gross: '31500.00',
    discounts: '1250.00',
    refunds: '650.00',
    net_sales: '29600.00',
    rounding: '-3.00',
    aov: '720.24',
  },
  byOrderType: [
    { label: 'Dine-in', orders: 30, net_sales: '22000.00' },
    { label: 'Takeaway', orders: 9, net_sales: '5100.00' },
    { label: 'Delivery', orders: 3, net_sales: '2500.00' },
  ],
  payments: [
    { method: 'Cash', collected: '14850.00' },
    { method: 'Card', collected: '9100.00' },
    { method: 'JazzCash', collected: '5000.00' },
  ],
  openBills: { count: 2, value: '1700.00' },
  cod: [{ rider: 'Bilal', amount: '1250.00' }],
  shifts: [{ till: 'Counter', cashier: 'Sara', status: 'approved', variance: '-20.00' }],
  voids: { events: 3, value: '1100.00' },
  waste: { records: 2 },
  topItems: [
    { item: 'Cappuccino Regular', items: 18 },
    { item: 'Chicken club sandwich', items: 7 },
  ],
  alerts: [{ label: 'Stock low', open: 2 }],
};

describe('day-end summary (step 6.5)', () => {
  it('sales, payments, what stood open, shifts, voids and alerts; no costs on paper', () => {
    const text = golden('day-end', renderDayEnd(dayEnd, options));
    expect(text).toContain('Costs and margins are on the day-end PDF.');
    expect(text).not.toMatch(/COGS|margin %/i);
    for (const line of text.split('\n')) expect(line.length).toBeLessThanOrEqual(48);
  });
});

describe('test page and text safety', () => {
  it('prints a test page with the printer and the line width', () => {
    const text = golden(
      'test-page',
      renderTestPage({ printerName: 'Counter printer', connection: 'spooler', at: AT }, options),
    );
    expect(text).toContain('TEST PRINT');
    expect(text).toContain('48 characters fit on each line.');
  });

  it('never sends control characters; text CP437 lacks becomes ASCII or ?', () => {
    expect(toPrintable('no\u001b[2J foam\u0007 × 2 — “hot”')).toBe('no [2J foam  x 2 - "hot"');
    expect(toPrintable('چائے')).toBe('????');
    expect(wrap('a verylongwordthatdoesnotfit here', 10, '  ')).toEqual([
      'a',
      '  verylong',
      '  wordthat',
      '  doesnotf',
      '  it here',
    ]);
  });
});

describe('the logo on a receipt', () => {
  it('prints without the white rows above and below it', () => {
    const rows = [0, 0, 0xff, 0, 0x81, 0];
    expect(trimRows({ width: 8, height: 6, data: Buffer.from(rows) })).toEqual({
      width: 8,
      height: 3,
      data: Buffer.from([0xff, 0, 0x81]),
    });
  });
});
