/**
 * Any report as an Excel file (owner's request, Dec 2026), in the colours of the shop's own
 * month files: gold title, green headings and totals, light orange rows. The rows and totals
 * are the report's own, as numbers and dates Excel can work with (AC-RPT-1); how the figures
 * are worked out is on a second sheet. Text typed by people is written as text, so it can
 * never run as a formula.
 */
import {
  Book,
  columnName,
  dateSerial,
  sheetName,
  sheetXml,
  type Cell as XCell,
  type CellStyle,
  type Row as XRow,
} from './xlsx/book.ts';
import type { Cell, Column, ColumnKind, Report } from './engine.ts';
import type { DayEnd } from './day-end.ts';
import { COLOURS } from './month-sheet.ts';

const FORMAT: Record<ColumnKind, string | undefined> = {
  date: 'dd/mm/yyyy',
  text: undefined,
  int: '#,##0',
  qty: '#,##0.###',
  money: '#,##0.00',
  cost: '#,##0.00',
  pct: '0.00',
};
const height = (points: number) => `ht="${String(points)}" customHeight="1"`;

interface Table {
  columns: { label: string; kind: ColumnKind }[];
  rows: (Cell | undefined)[][];
  totals?: (Cell | undefined)[];
}

/** Draws a title and tables under each other on one sheet. */
class Page {
  private readonly book: Book;
  private readonly rows = new Map<number, XRow>();
  private readonly merges: string[] = [];
  private readonly widths: number[] = [];
  private next = 1;

  constructor(book: Book) {
    this.book = book;
  }

  private cell(kind: ColumnKind, v: Cell | undefined, look: CellStyle): XCell {
    const number = kind !== 'text' && kind !== 'date';
    const style = this.book.style({
      border: true,
      align: number ? 'right' : kind === 'date' ? 'center' : 'left',
      ...(FORMAT[kind] ? { format: FORMAT[kind] } : {}),
      ...look,
    });
    if (v === null || v === undefined || v === '') return { style, value: null, kind: 'text' };
    const text = String(v);
    if (kind === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(text))
      return { style, value: dateSerial(text), kind: 'number' };
    if (number && /^-?\d+(\.\d+)?$/.test(text)) return { style, value: text, kind: 'number' };
    return { style, value: text, kind: 'text' };
  }

  private fit(column: number, text: string): void {
    this.widths[column] = Math.min(48, Math.max(this.widths[column] ?? 11, text.length + 3));
  }

  title(text: string, across: number): void {
    const style = this.book.style({
      bold: true,
      fill: COLOURS.title,
      border: true,
      align: 'center',
      middle: true,
    });
    const cells = new Map<number, XCell>();
    for (let c = 1; c <= across; c++)
      cells.set(c, { style, value: c === 1 ? text : null, kind: 'text' });
    this.rows.set(this.next, { attributes: height(21), cells });
    if (across > 1)
      this.merges.push(`A${String(this.next)}:${columnName(across)}${String(this.next)}`);
    this.next++;
  }

  table(t: Table): void {
    const line = (values: (Cell | undefined)[], look: CellStyle, heads = false) => {
      const cells = new Map<number, XCell>();
      t.columns.forEach((c, i) => {
        const v = values[i];
        const cell = this.cell(heads ? 'text' : c.kind, v, look);
        cells.set(i + 1, cell);
        this.fit(i, heads || c.kind === 'text' ? String(v ?? '') : `${String(v ?? '')}  `);
      });
      this.rows.set(this.next++, { attributes: heads ? height(30) : '', cells });
    };
    line(
      t.columns.map((c) => c.label),
      { bold: true, fill: COLOURS.head, align: 'center', middle: true, wrap: true },
      true,
    );
    for (const r of t.rows) line(r, { fill: COLOURS.day });
    if (t.totals) line(t.totals, { bold: true, fill: COLOURS.head });
  }

  gap(): void {
    this.next++;
  }

  text(values: string[]): void {
    const style = this.book.style({ wrap: true, align: 'left' });
    this.rows.set(this.next++, {
      attributes: '',
      cells: new Map(values.map((value, i) => [i + 1, { style, value, kind: 'text' }])),
    });
  }

  xml(freezeRows = 0, widths = this.widths): string {
    return sheetXml({
      rows: this.rows,
      widths,
      merges: this.merges,
      ...(freezeRows ? { freezeRows } : {}),
    });
  }
}

export function reportXlsx(report: Report, shopName: string): Buffer {
  const book = Book.create();
  const { columns, footer } = report;
  const page = new Page(book);
  page.title(`${shopName} - ${report.title}`, columns.length);
  page.title(footer.period, columns.length);
  const hasTotals = report.rows.length > 0 && columns.some((c) => report.totals[c.key] !== null);
  page.table({
    columns: columns.map((c: Column) => ({ label: c.label, kind: c.kind })),
    rows: report.rows.map((r) => columns.map((c) => r[c.key])),
    ...(hasTotals
      ? {
          totals: columns.map((c, i) =>
            i === 0 && report.totals[c.key] === null ? 'Total' : report.totals[c.key],
          ),
        }
      : {}),
  });
  const first = book.add(sheetName(report.title), page.xml(3), false);

  const notes = new Page(book);
  notes.title('How these figures are worked out', 2);
  notes.text(['Period', footer.period]);
  notes.text(['Business day', footer.businessDay]);
  for (const f of footer.filters) notes.text(['Filter', f]);
  for (const f of footer.formulas) notes.text([f.column, f.formula]);
  for (const n of footer.notes) notes.text(['Note', n]);
  book.add('Notes', notes.xml(0, [28, 100]), false);
  book.show(first);
  return book.save();
}

/** The day-end (FINANCE_REPORTING.md §7) as an Excel file: the tables of its PDF. */
export function dayEndXlsx(d: DayEnd, shopName: string): Buffer {
  const book = Book.create();
  const page = new Page(book);
  const s = d.sales;
  const ACROSS = 6;
  const table = (title: string, columns: [string, ColumnKind][], rows: (Cell | undefined)[][]) => {
    page.gap();
    page.title(title, columns.length);
    page.table({ columns: columns.map(([label, kind]) => ({ label, kind })), rows });
  };
  page.title(`${shopName} - Day-end report - Business date ${d.date}`, ACROSS);
  table(
    'Sales',
    [
      ['Figure', 'text'],
      ['Rs', 'money'],
    ],
    [
      ['Gross sales', s.gross],
      ['Promotions', s.promotions],
      ['Manual discounts', s.manual],
      ['Comps', s.comps],
      ['Refunds', s.refunds],
      ['Net sales', s.net_sales],
      ['Cash rounding', s.rounding],
      ['Collected', s.collected],
      ['Average order', s.aov],
    ],
  );
  table(
    'By order type',
    [
      ['Order type', 'text'],
      ['Orders', 'int'],
      ['Net sales', 'money'],
    ],
    [...d.byOrderType.map((o) => [o.label, o.orders, o.net_sales]), ['All', s.orders, s.net_sales]],
  );
  table(
    'Payment mix',
    [
      ['Method', 'text'],
      ['Payments', 'int'],
      ['Taken', 'money'],
      ['Refunded', 'money'],
      ['Collected', 'money'],
    ],
    d.payments.map((p) => [p.method, p.payments, p.taken, p.refunded, p.collected]),
  );
  if (d.tips && Number(d.tips) !== 0)
    table(
      'Tips',
      [
        ['What', 'text'],
        ['Rs', 'money'],
      ],
      [['Tips for the staff (not sales)', d.tips]],
    );
  table(
    'Still open when the day ended',
    [
      ['What', 'text'],
      ['How many', 'int'],
      ['Rs', 'money'],
    ],
    [
      ['Open bills', d.openBills.count, d.openBills.value],
      ...d.cod.map((c) => [`Cash with ${c.rider}`, c.deliveries, c.amount]),
    ],
  );
  table(
    'Cash shifts',
    [
      ['Till', 'text'],
      ['Cashier', 'text'],
      ['Status', 'text'],
      ['Expected', 'money'],
      ['Counted', 'money'],
      ['Variance', 'money'],
      ['Reason', 'text'],
      ['Approved by', 'text'],
    ],
    d.shifts.map((x) => [
      x.till,
      x.cashier,
      x.status,
      x.expected,
      x.counted,
      x.variance,
      x.reason,
      x.approved_by,
    ]),
  );
  table(
    'Voids and waste',
    [
      ['What', 'text'],
      ['How many', 'int'],
      ['Rs', 'money'],
    ],
    [
      ['Voided items', d.voids.units, d.voids.value],
      ['Waste records', d.waste.records, d.waste.cost],
    ],
  );
  const margins = d.profit !== null;
  table(
    'Top 10 items',
    [
      ['Item', 'text'],
      ['Sold', 'int'],
      ['Net sales', 'money'],
      ...(margins ? ([['Margin %', 'pct']] as [string, ColumnKind][]) : []),
    ],
    d.topItems.map((i) => [i.item, i.items, i.net_sales, ...(margins ? [i.margin] : [])]),
  );
  if (d.profit) {
    const p = d.profit;
    table(
      'Costs and margin',
      [
        ['Figure', 'text'],
        ['Value', 'cost'],
      ],
      [
        ['COGS', p.cogs],
        ['COGS coverage %', p.coverage],
        ['Waste', p.waste],
        ['Stock variance', p.variance],
        ['Gross profit after waste', p.gross_profit],
        ['Gross margin %', p.margin],
        ['Recorded operating result', p.needs_recipes ?? p.operating_result],
      ],
    );
  }
  table(
    'Alerts open at day end',
    [
      ['Alert', 'text'],
      ['Open', 'int'],
    ],
    d.alerts.map((a) => [a.label, a.open]),
  );
  book.show(book.add('Day-end', page.xml(), false));
  return book.save();
}
