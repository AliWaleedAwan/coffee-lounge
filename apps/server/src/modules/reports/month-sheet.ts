/**
 * The shop's own month sheet (owner's request, Dec 2026): one sheet a month, one row a day,
 * one column a category or item, as the shop kept by hand in "Items Wise Sale Details" and
 * "Items Wise Purchase Details". Row 1 is the title, row 2 the headings, rows 3 to 33 the
 * days, row 34 the grand total and row 35 the signature.
 *
 * Writing a day changes that day's cells and the totals, nothing else. Columns the shop added
 * by hand (e.g. "Guest Bill") are kept, and so is a figure typed by hand where the app has
 * nothing of its own to say. No database here, and no files: only the workbook in memory.
 */
import { Decimal } from '@cl/shared';
import { AppError } from '../../platform/errors.ts';
import {
  columnName,
  dateSerial,
  readRows,
  serialDate,
  sheetXml,
  writeRows,
  type Book,
  type Cell,
  type Row,
  type Sheet,
} from './xlsx/book.ts';

/** The shop's colours: gold title, green headings and totals, light orange days. */
export const COLOURS = { title: 'FFC000', head: '4EA72E', day: 'FBE3D6' } as const;
const AMOUNT = '_(* #,##0_);_(* (#,##0);_(* "-"??_);_(@_)';

export interface MonthBook {
  /** The words before " - DEC 2026" in row 1. */
  title: string;
  kind: 'sale' | 'purchase';
  /** Columns by category match the shop's own names for them; items match by name only. */
  by: 'category' | 'item';
}

/** One day as the app knows it, in rupees. Discount and purchase only on a sale sheet. */
export interface DayAmounts {
  columns: Record<string, string>;
  discount?: string;
  purchase?: string;
}

export interface DayToWrite {
  date: string;
  now: DayAmounts;
  /** What the app last wrote for the day; null when it never did. */
  before: DayAmounts | null;
  /** Only when the row is still empty: a day the app has written before, in another file. */
  onlyIfEmpty?: boolean;
  /** A finished day someone filled in by hand is theirs, unless the app wrote it. */
  keepHandwritten?: boolean;
}

const FIRST_DAY = 3;
const TOTAL_ROW = 34;
const SIGN_ROW = 35;
const TAILS = {
  sale: ['Sale', 'Discount', 'Total sale', 'Purchase', 'Profit'],
  purchase: ['Total'],
} as const;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

const tidy = (text: string) => text.replace(/\s+/g, ' ').trim();
/** Letters and digits of any script, so "Bread & Beyond" is "Bread Beyond". */
const plain = (text: string) =>
  tidy(
    text
      .toLowerCase()
      .replace(/['’]/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' '),
  ) || tidy(text); // a name of signs only
/** The shop's headings for categories that carry another name on the menu. */
const ALSO: Record<string, string> = {
  gaming: 'game',
  'bakery items': 'bakery',
  'walls ice cream': 'ice cream',
  'pepsi drink': 'pepsi cola',
  wraps: 'warps',
};
const loose = (text: string) =>
  (ALSO[plain(text)] ?? plain(text))
    .split(' ')
    .map((w) => (w.length > 3 ? w.replace(/s$/, '') : w))
    .sort()
    .join(' ');

const monthNumber = (month: string) => Number(month.slice(5, 7));
/** "DEC 26" on the sale file and "Dec 26" on the purchase file, as the shop names them. */
export function sheetNameOf(book: MonthBook, month: string): string {
  const name = MONTHS[monthNumber(month) - 1] ?? '';
  const cased = book.kind === 'sale' ? name : name.charAt(0) + name.slice(1).toLowerCase();
  return `${cased} ${month.slice(2, 4)}`;
}
/** "DEC 26", "Dec25", "June 26", "July 2025" → "2026-12" and so on; null for other sheets. */
export function monthOfSheet(name: string): string | null {
  const m = /^([a-z]{3})[a-z]*[\s'’.-]*(?:20)?(\d{2})$/i.exec(name.trim());
  const place = MONTHS.indexOf(m?.[1]?.toUpperCase() ?? '');
  return m && place >= 0 ? `20${m[2] ?? ''}-${String(place + 1).padStart(2, '0')}` : null;
}

const daysIn = (month: string) =>
  new Date(Date.UTC(Number(month.slice(0, 4)), monthNumber(month), 0)).getUTCDate();
const dateOf = (month: string, day: number) => `${month}-${String(day).padStart(2, '0')}`;

const amount = (cell: Cell | undefined): Decimal | null =>
  cell?.value && cell.kind === 'number' && /^-?\d+(\.\d+)?(E[+-]?\d+)?$/i.test(cell.value)
    ? new Decimal(cell.value)
    : null;

interface Layout {
  rows: Map<number, Row>;
  /** Headings of the body, from column B. */
  headings: string[];
  /** First column of the totals at the right. */
  tail: number;
  totalRow: number;
}

/** Reads a month sheet laid out as the shop's; null when it is laid out another way. */
function layoutOf(book: Book, kind: MonthBook['kind'], sheet: Sheet): Layout | null {
  const rows = readRows(book, book.xml(sheet));
  const head = rows.get(2);
  if (!head || plain(head.cells.get(1)?.value ?? '') !== 'date') return null;
  const names: string[] = [];
  for (let c = 2; ; c++) {
    const text = tidy(head.cells.get(c)?.value ?? '');
    if (!text) break;
    names.push(text);
  }
  const tails = TAILS[kind].map(plain);
  const body = names.length - tails.length;
  if (body < 0 || tails.some((t, i) => plain(names[body + i] ?? '') !== t)) return null;
  const totalRow = [...rows.keys()]
    .sort((a, b) => a - b)
    .find(
      (r) => r >= FIRST_DAY && /^g?\s*total/.test(plain(rows.get(r)?.cells.get(1)?.value ?? '')),
    );
  if (totalRow === undefined) return null;
  return { rows, headings: names.slice(0, body), tail: body + 2, totalRow };
}

/**
 * The row of a day. The shop's dates were typed as day/month: Excel read the first twelve of
 * a month as month/day, and left the others as text. Both are understood.
 */
function rowOfDay(layout: Layout, date: string): number | null {
  const month = monthNumber(date);
  const day = Number(date.slice(8, 10));
  for (let r = FIRST_DAY; r < layout.totalRow; r++) {
    const cell = layout.rows.get(r)?.cells.get(1);
    if (!cell?.value) continue;
    if (cell.kind === 'text') {
      if (Number(/^\s*(\d{1,2})\b/.exec(cell.value)?.[1]) === day) return r;
      continue;
    }
    const [, m, d] = serialDate(cell.value).split('-').map(Number);
    if ((m === month && d === day) || (d === month && m === day)) return r;
  }
  // A sheet without its dates filled in: by place.
  const place = FIRST_DAY + day - 1;
  return place < layout.totalRow && !layout.rows.get(place)?.cells.get(1)?.value ? place : null;
}

// ---------------------------------------------------------------- how a sheet looks

/** The styles and sizes a sheet is drawn with: the shop's last month, or the same look anew. */
interface Look {
  title: number;
  dateHead: number;
  head: number;
  tailHeads: number[];
  date: number;
  day: number;
  tailDays: number[];
  totalLabel: number;
  total: number;
  tailTotals: number[];
  sign: number;
  rowAttributes: Record<'title' | 'head' | 'day' | 'total' | 'sign', string>;
  widths: { date: number; column: number; tail: number };
  signature: string;
  page: string;
}

function freshLook(book: Book, m: MonthBook): Look {
  const sale = m.kind === 'sale';
  // Many long item names fit only when they are turned upwards.
  const upright = sale || m.by === 'item';
  const boxed = { border: true, middle: !sale } as const;
  const head = book.style({ ...boxed, bold: true, fill: COLOURS.head, align: 'center', upright });
  const day = { ...boxed, fill: COLOURS.day, format: AMOUNT, align: 'right' } as const;
  const total = {
    ...boxed,
    bold: true,
    fill: COLOURS.head,
    format: AMOUNT,
    align: 'right',
  } as const;
  const tail = TAILS[m.kind];
  const height = (points: number) => `ht="${String(points)}" customHeight="1"`;
  return {
    title: book.style({
      bold: true,
      underline: true,
      fill: COLOURS.title,
      border: true,
      align: 'center',
      middle: true,
    }),
    dateHead: head,
    head,
    tailHeads: tail.map(() => head),
    date: book.style({
      ...boxed,
      fill: COLOURS.day,
      format: 'dd/mm/yyyy',
      align: 'center',
      middle: true,
    }),
    day: book.style(day),
    tailDays: tail.map(() => book.style({ ...day, bold: true })),
    totalLabel: book.style({ ...boxed, bold: true, fill: COLOURS.head, align: 'center' }),
    total: book.style(total),
    tailTotals: tail.map(() => book.style(total)),
    sign: book.style({ align: 'left' }),
    rowAttributes: {
      title: height(21),
      head: height(m.by === 'item' ? 130 : sale ? 66 : 30),
      day: height(sale ? 14.25 : 18.75),
      total: height(sale ? 14.25 : 18.75),
      sign: height(sale ? 64.5 : 39),
    },
    widths: { date: 13, column: 10.9, tail: 12.5 },
    signature: sale
      ? 'IC/JCO Coffee Lounge: ____________'
      : 'IC/JCO Coffee Lounge: ____________.                                OIC Coffee Lounge:____________',
    page:
      '<printOptions horizontalCentered="1"/>' +
      '<pageMargins left="0.17" right="0.17" top="0.31" bottom="0.28" header="0.3" footer="0.3"/>' +
      `<pageSetup paperSize="9" scale="${sale ? '80' : '75'}" orientation="landscape"/>`,
  };
}

function lookOf(book: Book, sheet: Sheet, l: Layout, m: MonthBook): Look {
  const fresh = freshLook(book, m);
  const xml = book.xml(sheet);
  const style = (r: number, c: number, otherwise: number) =>
    l.rows.get(r)?.cells.get(c)?.style ?? otherwise;
  const tail = TAILS[m.kind];
  const attributes = (r: number, otherwise: string) => l.rows.get(r)?.attributes || otherwise;
  const widths = new Map<number, number>();
  for (const c of xml.matchAll(/<col\s(?:[^>"]|"[^"]*")*>/g)) {
    const at = (name: string) =>
      Number(new RegExp(`\\s${name}="([\\d.]+)"`).exec(c[0])?.[1] ?? 'NaN');
    for (let n = at('min'); n <= Math.min(at('max'), l.tail + tail.length); n++)
      widths.set(n, at('width'));
  }
  // Without columns of its own a sheet has nothing to copy for one.
  const body = l.headings.length > 0;
  return {
    title: style(1, 1, fresh.title),
    dateHead: style(2, 1, fresh.dateHead),
    head: body ? style(2, 2, fresh.head) : fresh.head,
    tailHeads: tail.map((_, i) => style(2, l.tail + i, fresh.head)),
    // Always day/month/year: the shop's own cells show whatever order Windows is set to.
    date: fresh.date,
    day: body ? style(FIRST_DAY, 2, fresh.day) : fresh.day,
    tailDays: tail.map((_, i) => style(FIRST_DAY, l.tail + i, fresh.day)),
    totalLabel: style(l.totalRow, 1, fresh.totalLabel),
    total: body ? style(l.totalRow, 2, fresh.total) : fresh.total,
    tailTotals: tail.map((_, i) => style(l.totalRow, l.tail + i, fresh.total)),
    sign: style(l.totalRow + 1, 1, fresh.sign),
    rowAttributes: {
      title: attributes(1, fresh.rowAttributes.title),
      head: attributes(2, fresh.rowAttributes.head),
      day: attributes(FIRST_DAY, fresh.rowAttributes.day),
      total: attributes(l.totalRow, fresh.rowAttributes.total),
      sign: attributes(l.totalRow + 1, fresh.rowAttributes.sign),
    },
    widths: {
      date: Math.max(widths.get(1) ?? 0, fresh.widths.date),
      column: widths.get(2) ?? fresh.widths.column,
      tail: widths.get(l.tail) ?? fresh.widths.tail,
    },
    signature: l.rows.get(l.totalRow + 1)?.cells.get(1)?.value ?? fresh.signature,
    // Without the link to the printer's own settings, which belong to the other sheet.
    page:
      [
        /<printOptions[^>]*>/.exec(xml)?.[0] ?? '',
        /<pageMargins[^>]*>/.exec(xml)?.[0] ?? '',
        (/<pageSetup[^>]*>/.exec(xml)?.[0] ?? '').replace(/\sr:id="[^"]*"/, ''),
      ].join('') || fresh.page,
  };
}

// ---------------------------------------------------------------- drawing a sheet

/** A month's sheet drawn from its headings; `old` is the sheet it replaces, with its figures. */
function draw(
  m: MonthBook,
  month: string,
  look: Look,
  headings: readonly string[],
  old: Layout | null,
): string {
  const tail = headings.length + 2;
  const tails = TAILS[m.kind];
  const last = tail + tails.length - 1;
  const rows = new Map<number, Row>();
  const text = (style: number, value: string | null): Cell => ({ style, value, kind: 'text' });
  const row = (n: number, attributes: string, cellAt: (c: number) => Cell) => {
    const cells = new Map<number, Cell>();
    for (let c = 1; c <= last; c++) cells.set(c, cellAt(c));
    rows.set(n, { attributes, cells });
  };
  const half = Math.max(1, Math.floor(last / 2));
  const title =
    tidy(old?.rows.get(1)?.cells.get(1)?.value ?? '') ||
    `${m.title} - ${MONTHS[monthNumber(month) - 1] ?? ''} ${month.slice(0, 4)}`;
  row(1, look.rowAttributes.title, (c) =>
    text(look.title, c === 1 || c === half + 1 ? title : null),
  );
  row(2, look.rowAttributes.head, (c) =>
    c === 1
      ? text(look.dateHead, 'Date')
      : c < tail
        ? text(look.head, headings[c - 2] ?? '')
        : text(look.tailHeads[c - tail] ?? look.head, tails[c - tail] ?? ''),
  );
  for (let r = FIRST_DAY; r < TOTAL_ROW; r++) {
    const day = r - FIRST_DAY + 1;
    const exists = day <= daysIn(month);
    const from = old && exists ? rowOfDay(old, dateOf(month, day)) : null;
    const kept = from === null ? undefined : old?.rows.get(from)?.cells;
    row(r, look.rowAttributes.day, (c) => {
      if (c === 1)
        return {
          style: look.date,
          value: exists ? dateSerial(dateOf(month, day)) : null,
          kind: 'number',
        };
      const style = c < tail ? look.day : (look.tailDays[c - tail] ?? look.day);
      const was = kept?.get(c < tail ? c : c - tail + (old?.tail ?? 0));
      return was && (c >= tail || c - 2 < (old?.headings.length ?? 0))
        ? { style: was.style, value: was.value, kind: was.kind }
        : { style, value: null, kind: 'number' };
    });
  }
  row(TOTAL_ROW, look.rowAttributes.total, (c) =>
    c === 1
      ? text(look.totalLabel, 'G.Total')
      : {
          style: c < tail ? look.total : (look.tailTotals[c - tail] ?? look.total),
          value: null,
          kind: 'number',
        },
  );
  row(SIGN_ROW, look.rowAttributes.sign, (c) => text(look.sign, c === 1 ? look.signature : null));
  // What people wrote beside the table, below it, or along the signature.
  const oldLast = last - tail + (old?.tail ?? 0);
  let signed = false;
  for (const [r, { attributes, cells }] of old?.rows ?? []) {
    const below = r - (old?.totalRow ?? 0);
    const to = below >= 0 ? TOTAL_ROW + below : r;
    for (const [c, cell] of cells) {
      if (cell.value === null || (c <= oldLast && (below < 1 || (below === 1 && c === 1))))
        continue;
      const into = rows.get(to) ?? { attributes, cells: new Map<number, Cell>() };
      rows.set(to, into);
      into.cells.set(c <= oldLast ? c : c + last - oldLast, {
        style: cell.style,
        value: cell.value,
        kind: cell.kind,
      });
      if (to === SIGN_ROW) signed = true;
    }
  }
  const at = (c: number, r: number) => `${columnName(c)}${String(r)}`;
  return sheetXml({
    rows,
    widths: Array.from({ length: last }, (_, i) =>
      i === 0 ? look.widths.date : i + 1 < tail ? look.widths.column : look.widths.tail,
    ),
    merges: [
      ...(half > 1 ? [`${at(1, 1)}:${at(half, 1)}`] : []),
      ...(last > half + 1 ? [`${at(half + 1, 1)}:${at(last, 1)}`] : []),
      ...(signed ? [] : [`${at(1, SIGN_ROW)}:${at(last, SIGN_ROW)}`]),
    ],
    page: look.page,
  });
}

// ---------------------------------------------------------------- writing days

/** For each of the app's names, the heading it goes under; null when there is none yet. */
function matcher(m: MonthBook, headings: readonly string[]) {
  const exact = new Map(headings.map((h, i) => [plain(h), i]));
  const near = new Map(headings.map((h, i) => [loose(h), i]));
  return (name: string): number | null =>
    exact.get(plain(name)) ?? (m.by === 'category' ? near.get(loose(name)) : undefined) ?? null;
}

const isZero = (v: string) => new Decimal(v).isZero();

/** The amounts of a day under the sheet's headings (two names can share one heading). */
function placed(match: (name: string) => number | null, day: DayAmounts | null) {
  const out = new Map<number, Decimal>();
  for (const [name, value] of Object.entries(day?.columns ?? {})) {
    const i = match(name);
    if (i !== null) out.set(i, (out.get(i) ?? new Decimal(0)).plus(value));
  }
  return out;
}

const findMonth = (book: Book, month: string) =>
  book.sheets().find((s) => monthOfSheet(s.name) === month);

/**
 * Writes days of one month into the workbook, adding the month's sheet in front when it is not
 * there, and a column for each name that has none: those the file always has and the days'.
 * Returns the sheet and the days left alone because someone filled them in by hand.
 */
export function writeDays(
  book: Book,
  m: MonthBook,
  month: string,
  days: readonly DayToWrite[],
  /** Columns the sheet has even without a figure, in order. */
  always: readonly string[] = [],
): { sheet: Sheet; kept: string[] } {
  let sheet = findMonth(book, month);
  let layout = sheet ? layoutOf(book, m.kind, sheet) : null;
  let earlierHeadings: readonly string[] | null = null;
  if (sheet && !layout) {
    throw new AppError(
      'VALIDATION_FAILED',
      `The sheet "${sheet.name.trim()}" is laid out another way, so it was not changed. Row 2 must start with Date and end with ${TAILS[m.kind].join(', ')}, and the last row must start with G.Total. Rename that sheet and try again to get a new one.`,
    );
  }

  const wanted = [
    ...always,
    ...days.flatMap((d) =>
      Object.entries(d.now.columns)
        .filter(([, v]) => !isZero(v))
        .map(([name]) => name),
    ),
  ];
  const withNew = (headings: readonly string[], names: readonly string[]) => {
    const all = [...headings];
    const live = new Set(always.map(plain));
    for (const name of names) {
      const i = matcher(m, all)(name);
      const under = plain(all[i ?? -1] ?? '');
      // A heading with nearly the same name will do, unless it is another category's own.
      if (i === null || (under !== plain(name) && live.has(under))) all.push(tidy(name));
    }
    return all;
  };

  if (!sheet || !layout) {
    // The new month looks like the latest one before it, with the same columns.
    const earlier = book
      .sheets()
      .flatMap((s) => {
        const of = monthOfSheet(s.name);
        return of && of < month ? [{ s, of }] : [];
      })
      .sort((a, b) => b.of.localeCompare(a.of));
    let model: { sheet: Sheet; layout: Layout } | null = null;
    for (const { s } of earlier) {
      const l = layoutOf(book, m.kind, s);
      if (l) model = { sheet: s, layout: l };
      if (l) break;
    }
    const look = model ? lookOf(book, model.sheet, model.layout, m) : freshLook(book, m);
    const headings = withNew(model?.layout.headings ?? [], wanted);
    const newest = book.sheets().every((s) => (monthOfSheet(s.name) ?? '') < month);
    sheet = book.add(sheetNameOf(m, month), draw(m, month, look, headings, null), newest);
  } else {
    earlierHeadings = layout.headings;
    const headings = withNew(layout.headings, wanted);
    if (headings.length > layout.headings.length) {
      // Pictures and comments are kept in files of their own, which the sheet names at its end.
      const xml = book.xml(sheet);
      const attached = ['drawing', 'legacyDrawing'].map(
        (tag) => new RegExp(`<${tag}\\s[^>]*/>`).exec(xml)?.[0] ?? '',
      );
      const drawn = draw(m, month, lookOf(book, sheet, layout, m), headings, layout);
      book.setXml(
        sheet,
        drawn.replace('</worksheet>', () => `${attached.join('')}</worksheet>`),
      );
    }
  }
  layout = layoutOf(book, m.kind, sheet);
  if (!layout) throw new Error('the month sheet cannot be read back');

  const kept: string[] = [];
  const match = matcher(m, layout.headings);
  // What was written before went under the headings there were then; new ones come after them.
  const matchBefore = matcher(m, earlierHeadings ?? layout.headings);
  const { rows, tail, headings } = layout;
  for (const d of days) {
    const r = rowOfDay(layout, d.date);
    if (r === null)
      throw new AppError(
        'VALIDATION_FAILED',
        `The sheet "${sheet.name.trim()}" has no row for ${d.date}`,
      );
    const cells = rows.get(r)?.cells ?? new Map<number, Cell>();
    rows.set(r, { attributes: rows.get(r)?.attributes ?? '', cells });
    const inputs = [
      ...headings.map((_, i) => i + 2),
      ...(m.kind === 'sale' ? [tail + 1, tail + 3] : []),
    ];
    const filled = inputs.some((c) => amount(cells.get(c))?.isZero() === false);
    if (filled && d.onlyIfEmpty) continue;
    if (filled && d.keepHandwritten && d.before === null) {
      kept.push(d.date);
      continue;
    }
    const now = placed(match, d.now);
    const before = placed(matchBefore, d.before);
    const put = (c: number, value: Decimal, last: Decimal | undefined) => {
      const cell = cells.get(c);
      const there = amount(cell);
      // Nothing to say, and a figure the app did not write: someone typed it.
      if (value.isZero() && there && !there.isZero() && !(last && there.equals(last))) return;
      if (value.isZero() && !there && cell?.value) return; // a word, not a figure
      cells.set(c, {
        style: cell?.style ?? cells.get(2)?.style ?? 0,
        value: value.toString(),
        kind: 'number',
      });
    };
    headings.forEach((_, i) => {
      put(i + 2, now.get(i) ?? new Decimal(0), before.get(i));
    });
    if (m.kind === 'sale') {
      const was = (v: string | undefined) => (v === undefined ? undefined : new Decimal(v));
      put(tail + 1, new Decimal(d.now.discount ?? 0), was(d.before?.discount));
      put(tail + 3, new Decimal(d.now.purchase ?? 0), was(d.before?.purchase));
    }
  }
  totals(layout, m.kind);
  book.setXml(
    sheet,
    book
      .xml(sheet)
      .replace(
        /<sheetData>[\s\S]*?<\/sheetData>/,
        () => `<sheetData>${writeRows(rows)}</sheetData>`,
      ),
  );
  book.show(sheet);
  return { sheet, kept };
}

/** The sums at the right and in the last row, as formulas with their results. */
function totals(l: Layout, kind: MonthBook['kind']): void {
  const zero = new Decimal(0);
  const set = (r: number, c: number, formula: string, value: Decimal) => {
    const cells = l.rows.get(r)?.cells;
    if (!cells) return;
    cells.set(c, {
      style: cells.get(c)?.style ?? cells.get(2)?.style ?? 0,
      value: value.toString(),
      kind: 'number',
      formula,
    });
  };
  const sums = new Map<number, Decimal>();
  const width = l.tail + TAILS[kind].length - 1;
  for (let r = FIRST_DAY; r < l.totalRow; r++) {
    const cells = l.rows.get(r)?.cells;
    if (!cells) continue;
    const at = (c: number) => amount(cells.get(c)) ?? zero;
    const name = (c: number) => `${columnName(c)}${String(r)}`;
    let sum = zero;
    for (let c = 2; c < l.tail; c++) sum = sum.plus(at(c));
    if (l.tail > 2) set(r, l.tail, `SUM(B${String(r)}:${name(l.tail - 1)})`, sum);
    if (kind === 'sale') {
      const net = sum.minus(at(l.tail + 1));
      set(r, l.tail + 2, `${name(l.tail)}-${name(l.tail + 1)}`, net);
      set(r, l.tail + 4, `${name(l.tail + 2)}-${name(l.tail + 3)}`, net.minus(at(l.tail + 3)));
    }
    for (let c = 2; c <= width; c++) sums.set(c, (sums.get(c) ?? zero).plus(at(c)));
  }
  for (let c = 2; c <= width; c++) {
    const n = columnName(c);
    set(
      l.totalRow,
      c,
      `SUM(${n}${String(FIRST_DAY)}:${n}${String(l.totalRow - 1)})`,
      sums.get(c) ?? zero,
    );
  }
}

// ---------------------------------------------------------------- reading a month back

export interface MonthTable {
  title: string;
  headings: string[];
  /** One row a day that has a figure: the date, then a value under each heading. */
  rows: { date: string; values: (string | null)[] }[];
  totals: (string | null)[];
}

/** A month as it stands in the file, for the PDF; null when the file has no such sheet. */
export function readMonth(book: Book, m: MonthBook, month: string): MonthTable | null {
  const sheet = findMonth(book, month);
  const l = sheet ? layoutOf(book, m.kind, sheet) : null;
  if (!l) return null;
  const headings = [...l.headings, ...TAILS[m.kind]];
  const values = (r: number) =>
    headings.map((_, i) => amount(l.rows.get(r)?.cells.get(i + 2))?.toString() ?? null);
  const rows = [];
  for (let day = 1; day <= daysIn(month); day++) {
    const date = dateOf(month, day);
    const r = rowOfDay(l, date);
    if (r === null) continue;
    const line = values(r);
    if (line.some((v) => v !== null && !isZero(v))) rows.push({ date, values: line });
  }
  return {
    title: tidy(l.rows.get(1)?.cells.get(1)?.value ?? '') || m.title,
    headings,
    rows,
    totals: values(l.totalRow),
  };
}
