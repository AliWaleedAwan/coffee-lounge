/**
 * The shop's month sheets (owner's request, Dec 2026), on workbooks in memory: a day goes in
 * its own row, a new month gets its sheet in front in the same look, new names get columns,
 * and what people typed by hand stays. The old file here is made up, with the date quirks of
 * the real ones (days 1 to 12 stored as month/day, the rest as text).
 */
import { describe, expect, it } from 'vitest';
import {
  monthOfSheet,
  readMonth,
  writeDays,
  type DayAmounts,
  type DayToWrite,
  type MonthBook,
} from '../../src/modules/reports/month-sheet.ts';
import {
  Book,
  columnName,
  columnNumber,
  dateSerial,
  readRows,
  serialDate,
  sheetXml,
  type Cell,
  type Row,
} from '../../src/modules/reports/xlsx/book.ts';
import { folderProblem } from '../../src/modules/settings/report-folder.ts';

const SALE: MonthBook = { title: 'ITEMS WISE SALE DETAIL', kind: 'sale', by: 'category' };
const PURCHASE: MonthBook = {
  title: 'ITEMS WISE PURCHASE DETAIL',
  kind: 'purchase',
  by: 'category',
};
const day = (
  date: string,
  columns: Record<string, string>,
  rest: Partial<DayAmounts> = {},
  options: Partial<DayToWrite> = {},
): DayToWrite => ({
  date,
  now: { columns, discount: '0', purchase: '0', ...rest },
  before: null,
  ...options,
});
/** One day of a month as heading → value, without the zeros. */
function read(book: Book, m: MonthBook, date: string) {
  const table = readMonth(book, m, date.slice(0, 7));
  const values = table?.rows.find((r) => r.date === date)?.values ?? [];
  return Object.fromEntries(
    (table?.headings ?? []).flatMap((h, i) =>
      values[i] && values[i] !== '0' ? [[h, values[i]]] : [],
    ),
  );
}
const reopened = (book: Book) => Book.open(book.save());

/** "Nov 26  " and "DEC 26" as kept by hand, December filled in up to the 2nd and on the 13th. */
function oldFile(): Book {
  const book = Book.create();
  const style = book.style({ bold: true, fill: 'FFC000' });
  const heads = ['Date ', 'Bakery ', 'Dessert', ' Beef Steak', "Warp's", 'Guest Bill'];
  const all = [...heads, 'Sale', 'Discount', 'Total sale', 'Purchase', 'Profit '];
  const sheet = (month: number, filled: number[]) => {
    const rows = new Map<number, Row>();
    const text = (value: string): Cell => ({ style, value, kind: 'text' });
    const put = (n: number, cells: Cell[]) =>
      rows.set(n, { attributes: '', cells: new Map(cells.map((c, i) => [i + 1, c])) });
    put(1, [text('ITEMS WISE SALE DETIAL')]);
    put(2, all.map(text));
    const mm = String(month).padStart(2, '0');
    for (let d = 1; d <= 31; d++) {
      const dd = String(d).padStart(2, '0');
      const date: Cell =
        d <= 12
          ? { style, value: dateSerial(`2026-${dd}-${mm}`), kind: 'number' }
          : text(`${dd}/${mm}/2026`);
      const figures = filled.includes(d) ? ['100', '20', '0', '0', '5'] : [];
      put(d + 2, [date, ...figures.map((value): Cell => ({ style, value, kind: 'number' }))]);
    }
    put(34, [text('G.Total')]);
    put(35, [text('Signed: ____')]);
    return sheetXml({ rows, widths: all.map(() => 10) });
  };
  book.add('DEC 26', sheet(12, [1, 2, 13]), false);
  book.add('NOV 26  ', sheet(11, [1]), false);
  return reopened(book);
}

describe('a new file', () => {
  it('starts with the month, its days and the totals; the same day again replaces its row', () => {
    let book = Book.create();
    const first = writeDays(
      book,
      SALE,
      '2026-12',
      [day('2026-12-31', { Coffee: '450.50', Tea: '100' }, { discount: '50', purchase: '200' })],
      ['Tea', 'Coffee', 'Pizza'],
    );
    expect(first.sheet.name).toBe('DEC 26');
    book = reopened(book);
    expect(readMonth(book, SALE, '2026-12')?.headings).toEqual([
      'Tea',
      'Coffee',
      'Pizza',
      'Sale',
      'Discount',
      'Total sale',
      'Purchase',
      'Profit',
    ]);
    expect(read(book, SALE, '2026-12-31')).toEqual({
      Tea: '100',
      Coffee: '450.5',
      Sale: '550.5',
      Discount: '50',
      'Total sale': '500.5',
      Purchase: '200',
      Profit: '300.5',
    });
    const before = {
      columns: { Coffee: '450.50', Tea: '100' },
      discount: '50',
      purchase: '200',
    };
    writeDays(book, SALE, '2026-12', [day('2026-12-31', { Coffee: '900' }, {}, { before })]);
    expect(read(book, SALE, '2026-12-31')).toEqual({
      Coffee: '900',
      Sale: '900',
      'Total sale': '900',
      Profit: '900',
    });
    expect(readMonth(book, SALE, '2026-12')?.rows).toHaveLength(1);
  });

  it('gets the next month in front, alone selected, with the same columns', () => {
    let book = Book.create();
    writeDays(book, PURCHASE, '2026-12', [day('2026-12-31', { Oil: '500' })]);
    writeDays(book, PURCHASE, '2027-01', [day('2027-01-01', { Rice: '70' })]);
    book = reopened(book);
    expect(book.sheets().map((s) => s.name)).toEqual(['Jan 27', 'Dec 26']);
    expect(readMonth(book, PURCHASE, '2027-01')?.headings).toEqual(['Oil', 'Rice', 'Total']);
    expect(read(book, PURCHASE, '2026-12-31')).toEqual({ Oil: '500', Total: '500' });
    const selected = book.sheets().map((s) => book.xml(s).includes('tabSelected="1"'));
    expect(selected).toEqual([true, false]);
    expect(readMonth(book, PURCHASE, '2027-01')?.title).toBe(
      'ITEMS WISE PURCHASE DETAIL - JAN 2027',
    );
  });

  it('writes names as text, whatever characters they hold', () => {
    const book = Book.create();
    const name = '=SUM(A1) & <b>"چائے"</b> $& $1';
    writeDays(book, { ...SALE, by: 'item' }, '2026-12', [day('2026-12-05', { [name]: '10' })]);
    const back = reopened(book);
    expect(read(back, { ...SALE, by: 'item' }, '2026-12-05')[name]).toBe('10');
  });
});

describe('the file the shop kept by hand', () => {
  it('has its rows found by either kind of date, and other sheets left as they were', () => {
    const book = oldFile();
    const november = book.sheets()[1];
    if (!november) throw new Error('no November');
    const was = book.xml(november);
    writeDays(book, SALE, '2026-12', [
      day('2026-12-05', { 'Bakery Items': '7', Desserts: '8', 'Steak Beef': '9', Wraps: '1' }),
      day('2026-12-31', { Bakery: '3' }),
    ]);
    const back = reopened(book);
    expect(read(back, SALE, '2026-12-05')).toMatchObject({
      Bakery: '7',
      Dessert: '8',
      'Beef Steak': '9',
      "Warp's": '1',
      Sale: '25',
    });
    expect(read(back, SALE, '2026-12-31')).toMatchObject({ Bakery: '3' });
    expect(back.xml(november)).toBe(was);
    expect(back.sheets().map((s) => s.name)).toEqual(['DEC 26', 'NOV 26  ']);
  });

  it('keeps finished days filled in by hand, and hand-typed figures the app has no word on', () => {
    const book = oldFile();
    const { kept } = writeDays(book, SALE, '2026-12', [
      day('2026-12-02', { Bakery: '999' }, {}, { keepHandwritten: true }),
      day('2026-12-03', { Bakery: '40' }, {}, { keepHandwritten: true }),
      day('2026-12-13', { Dessert: '30' }),
    ]);
    expect(kept).toEqual(['2026-12-02']);
    expect(read(book, SALE, '2026-12-02')).toMatchObject({ Bakery: '100', Dessert: '20' });
    expect(read(book, SALE, '2026-12-03')).toMatchObject({ Bakery: '40' });
    // Today's row: the app's figure for desserts; bakery and the guest bill as typed.
    expect(read(book, SALE, '2026-12-13')).toMatchObject({
      Bakery: '100',
      Dessert: '30',
      'Guest Bill': '5',
      Sale: '135',
    });
  });

  it('gets a column before the totals for a new category, with every figure still in place', () => {
    const book = oldFile();
    writeDays(book, SALE, '2026-12', [day('2026-12-31', { Pakistani: '60' }, { purchase: '10' })]);
    const back = reopened(book);
    const table = readMonth(back, SALE, '2026-12');
    expect(table?.headings.slice(4)).toEqual([
      'Guest Bill',
      'Pakistani',
      'Sale',
      'Discount',
      'Total sale',
      'Purchase',
      'Profit',
    ]);
    expect(table?.rows.map((r) => r.date)).toEqual([
      '2026-12-01',
      '2026-12-02',
      '2026-12-13',
      '2026-12-31',
    ]);
    expect(read(back, SALE, '2026-12-01')).toMatchObject({ Bakery: '100', Sale: '125' });
    expect(read(back, SALE, '2026-12-31')).toMatchObject({ Pakistani: '60', Profit: '50' });
    expect(table?.totals[table.headings.indexOf('Sale')]).toBe('435');
  });

  it('gets every category the file always has, also in a sheet started without any', () => {
    const book = Book.create();
    writeDays(book, PURCHASE, '2026-12', [day('2026-12-01', {})]);
    expect(readMonth(book, PURCHASE, '2026-12')?.headings).toEqual(['Total']);
    const always = ['Dairy', 'Meat', 'Mixed'];
    const today = day('2026-12-02', { Meat: '70' });
    writeDays(book, PURCHASE, '2026-12', [today], always);
    writeDays(book, PURCHASE, '2026-12', [today], always); // once, not again
    const table = readMonth(reopened(book), PURCHASE, '2026-12');
    expect(table?.headings).toEqual([...always, 'Total']);
    expect(table?.totals).toEqual(['0', '70', '0', '70']);
  });

  it('adds the missing categories to the shop’s own sheet, not those under another name', () => {
    const book = oldFile();
    const always = ['Bakery Items', 'Wraps', 'Hot Coffee'];
    writeDays(book, SALE, '2026-12', [day('2026-12-31', { Wraps: '60' })], always);
    const back = reopened(book);
    expect(readMonth(back, SALE, '2026-12')?.headings.slice(0, 6)).toEqual([
      'Bakery',
      'Dessert',
      'Beef Steak',
      "Warp's",
      'Guest Bill',
      'Hot Coffee',
    ]);
    expect(read(back, SALE, '2026-12-31')).toMatchObject({ "Warp's": '60', Sale: '60' });
    expect(read(back, SALE, '2026-12-01')).toMatchObject({ Bakery: '100', Sale: '125' });
  });

  it('keeps notes beside and below the table, and the look of single cells, with a new column', () => {
    const book = oldFile();
    const sheet = book.sheets().find((s) => s.name === 'DEC 26');
    if (!sheet) throw new Error('no sheet');
    const red = book.style({ fill: 'FF0000' });
    const note = (at: string, text: string) =>
      `<c r="${at}" t="inlineStr"><is><t>${text}</t></is></c>`;
    book.setXml(
      sheet,
      book
        .xml(sheet)
        .replace(
          /(<row r="5"[^>]*>.*?)<\/row>/,
          (_, row: string) => `${row}${note('M5', 'beside')}</row>`,
        )
        .replace(
          /(<row r="35"[^>]*>.*?)<\/row>/,
          (_, row: string) => `${row}${note('D35', 'signed too')}</row>`,
        )
        .replace(/<c r="B3" s="\d+"/, `<c r="B3" s="${String(red)}"`)
        .replace('</sheetData>', `<row r="37">${note('A37', 'below')}</row></sheetData>`),
    );
    writeDays(book, SALE, '2026-12', [day('2026-12-31', {})], ['Tea']);
    const back = reopened(book);
    const after = back.sheets().find((s) => s.name === 'DEC 26');
    if (!after) throw new Error('no sheet');
    const rows = readRows(back, back.xml(after));
    const at = (r: number, c: number) => rows.get(r)?.cells.get(c);
    expect(at(2, 7)?.value).toBe('Tea');
    expect(at(5, 14)?.value).toBe('beside'); // one column on, as the table grew by one
    expect(at(35, 1)?.value).toBe('Signed: ____');
    expect(at(35, 4)?.value).toBe('signed too');
    expect(at(37, 1)?.value).toBe('below');
    expect(at(3, 2)?.style).toBe(red);
  });

  it('gives two categories with nearly the same name a column each, and the same name one', () => {
    const always = ['Burger', 'Burgers', 'Tea', 'tea', '☕', '🍕'];
    const fresh = Book.create();
    writeDays(fresh, SALE, '2026-12', [day('2026-12-01', { tea: '5' })], always);
    expect(readMonth(fresh, SALE, '2026-12')?.headings.slice(0, 5)).toEqual([
      'Burger',
      'Burgers',
      'Tea',
      '☕',
      '🍕',
    ]);
    // A sheet that had them together: the day is split, and not counted twice.
    const book = Book.create();
    const first = day('2026-12-01', { Burger: '11' });
    writeDays(book, SALE, '2026-12', [day('2026-12-02', { Burgers: '1' })]);
    writeDays(book, SALE, '2026-12', [first]);
    expect(read(book, SALE, '2026-12-01')).toMatchObject({ Burgers: '11' });
    const again = { ...first, before: first.now };
    writeDays(book, SALE, '2026-12', [again], ['Burger', 'Burgers']);
    expect(read(book, SALE, '2026-12-01')).toEqual({
      Burger: '11',
      Sale: '11',
      'Total sale': '11',
      Profit: '11',
    });
  });

  it('gives January the look and columns of December, empty', () => {
    const book = oldFile();
    writeDays(book, SALE, '2027-01', [day('2027-01-01', { Bakery: '5' })]);
    const table = readMonth(reopened(book), SALE, '2027-01');
    expect(table?.headings[4]).toBe('Guest Bill');
    expect(table?.rows).toHaveLength(1);
    expect(table?.title).toBe('ITEMS WISE SALE DETAIL - JAN 2027');
  });

  it('is refused, not changed, when the month is laid out another way', () => {
    const book = oldFile();
    expect(() => writeDays(book, PURCHASE, '2026-12', [day('2026-12-31', { Oil: '1' })])).toThrow(
      /laid out another way/,
    );
  });
});

describe('small rules', () => {
  it('reads month names as the shop wrote them', () => {
    expect(
      ['DEC 26', 'Dec25', 'June 26', 'July 25 ', 'NOV 26  ', 'Sheet1'].map(monthOfSheet),
    ).toEqual(['2026-12', '2025-12', '2026-06', '2025-07', '2026-11', null]);
  });
  it('counts columns and dates as Excel does', () => {
    expect([1, 26, 27, 43, 703].map(columnName)).toEqual(['A', 'Z', 'AA', 'AQ', 'AAA']);
    expect(columnNumber('AQ')).toBe(43);
    expect(dateSerial('2026-12-31')).toBe('46387');
    expect(serialDate('46387')).toBe('2026-12-31');
  });
  it('takes only folders of the PC itself, outside Windows', () => {
    expect(folderProblem('D:\\Coffee Lounge Reports', true)).toBeNull();
    for (const bad of [
      '\\\\other-pc\\share',
      '//other-pc/share',
      'reports',
      'D:reports',
      'D:\\a\\b:c',
      'C:\\Windows\\Temp',
      'C:\\x\\..\\ProgramData\\CoffeeLounge',
    ])
      expect(folderProblem(bad, true), bad).not.toBeNull();
  });
});

describe('how a file opens', () => {
  it('in the normal view, also where it was kept in Page Break Preview', () => {
    const book = oldFile();
    for (const s of book.sheets())
      book.setXml(
        s,
        book
          .xml(s)
          .replace(
            '<sheetView',
            '<sheetView view="pageBreakPreview" zoomScale="60" zoomScaleNormal="90"',
          ),
      );
    writeDays(book, SALE, '2026-12', [day('2026-12-14', { Bakery: '300' })]);
    writeDays(book, SALE, '2027-01', [day('2027-01-01', { Bakery: '400' })]);
    const after = reopened(book);
    expect(after.sheets()).toHaveLength(3);
    for (const s of after.sheets()) expect(after.xml(s)).not.toContain('pageBreakPreview');
    const nov = after.sheets().find((s) => s.name.startsWith('NOV'));
    expect(nov && after.xml(nov)).toContain('zoomScale="90"');
    expect(read(after, SALE, '2026-12-01')['Bakery']).toBe('100');
  });
});
