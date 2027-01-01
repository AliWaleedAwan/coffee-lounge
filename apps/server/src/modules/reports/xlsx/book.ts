/**
 * Just enough of the Excel file format (Office Open XML) for the shop's reports: a new
 * workbook, or one that exists and gets a sheet added or changed. Every other sheet of an
 * existing file, its styles included, is left exactly as it was. Needs no library, so
 * nothing new runs on the shop PC.
 */
import { ZipFile } from './zip.ts';

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
export const XLSX_TYPE = `${TYPE}.sheet`;
const DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export const escapeXml = (text: string): string =>
  text
    // XML allows no control characters except tab and line ends.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export const unescapeXml = (text: string): string =>
  text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
    if (typeof hex === 'string') return String.fromCodePoint(parseInt(hex, 16));
    if (typeof dec === 'string') return String.fromCodePoint(Number(dec));
    return NAMED[String(name)] ?? all;
  });

export const attribute = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m?.[1] === undefined ? undefined : unescapeXml(m[1]);
};

/** 1 → A, 27 → AA. */
export function columnName(n: number): string {
  let out = '';
  for (let v = n; v > 0; v = Math.floor((v - 1) / 26))
    out = String.fromCharCode(65 + ((v - 1) % 26)) + out;
  return out;
}
export function columnNumber(name: string): number {
  let n = 0;
  for (const ch of name) n = n * 26 + ch.charCodeAt(0) - 64;
  return n;
}

/** An Excel date is the number of days since 30 December 1899. */
const EPOCH = Date.UTC(1899, 11, 30);
export const dateSerial = (iso: string): string =>
  String((Date.parse(`${iso}T00:00:00Z`) - EPOCH) / 86_400_000);
export const serialDate = (serial: string): string =>
  new Date(EPOCH + Math.floor(Number(serial)) * 86_400_000).toISOString().slice(0, 10);

/** Every `<tag …>…</tag>` or `<tag …/>` of an element that is never nested in itself. */
export function elements(xml: string, tag: string): { open: string; inner: string; xml: string }[] {
  const found = xml.matchAll(
    new RegExp(`(<${tag}(?=[\\s>/])(?:[^>"]|"[^"]*")*?)(?:/>|>([\\s\\S]*?)</${tag}>)`, 'g'),
  );
  return [...found].map((m) => ({ open: `${m[1] ?? ''}>`, inner: m[2] ?? '', xml: m[0] }));
}

// ---------------------------------------------------------------- styles

export interface CellStyle {
  bold?: boolean;
  underline?: boolean;
  size?: number;
  /** "RRGGBB" */
  fill?: string;
  border?: boolean;
  /** A number format such as `#,##0`; none is General. */
  format?: string;
  align?: 'left' | 'center' | 'right';
  middle?: boolean;
  wrap?: boolean;
  /** Text turned upwards, as the headings of the shop's sale sheet. */
  upright?: boolean;
}

const EMPTY_STYLES =
  `${DECLARATION}<styleSheet xmlns="${MAIN}">` +
  '<fonts count="1"><font><sz val="11"/><name val="Arial"/><family val="2"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

export interface Sheet {
  name: string;
  path: string;
}

export class Book {
  private readonly zip: ZipFile;
  private strings: string[] | null = null;
  private readonly made = new Map<string, number>();

  private constructor(zip: ZipFile) {
    this.zip = zip;
  }

  static create(): Book {
    const zip = new ZipFile();
    zip.set(
      '[Content_Types].xml',
      `${DECLARATION}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TYPE}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${TYPE}.styles+xml"/></Types>`,
    );
    zip.set(
      '_rels/.rels',
      `${DECLARATION}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    );
    zip.set(
      'xl/workbook.xml',
      `${DECLARATION}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><bookViews><workbookView/></bookViews><sheets></sheets><calcPr calcId="191028"/></workbook>`,
    );
    zip.set(
      'xl/_rels/workbook.xml.rels',
      `${DECLARATION}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    );
    zip.set('xl/styles.xml', EMPTY_STYLES);
    return new Book(zip);
  }

  static open(file: Buffer): Book {
    const book = new Book(ZipFile.read(file));
    // Files of other programs may prefix every tag (`<x:sheet>`): those are not changed here.
    if (book.sheets().length === 0) throw new Error('no sheets could be read');
    return book;
  }

  sheets(): Sheet[] {
    const targets = new Map(
      elements(this.zip.text('xl/_rels/workbook.xml.rels'), 'Relationship').map((r) => [
        attribute(r.open, 'Id'),
        attribute(r.open, 'Target') ?? '',
      ]),
    );
    return elements(this.zip.text('xl/workbook.xml'), 'sheet').flatMap((s) => {
      const target = targets.get(attribute(s.open, 'r:id'));
      if (!target) return [];
      const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
      return [{ name: attribute(s.open, 'name') ?? '', path }];
    });
  }

  xml(sheet: Sheet): string {
    return this.zip.text(sheet.path);
  }

  setXml(sheet: Sheet, xml: string): void {
    this.zip.set(sheet.path, xml);
  }

  /** Adds a sheet before all others (`first`) or after them. */
  add(name: string, xml: string, first: boolean): Sheet {
    let n = 1;
    while (this.zip.has(`xl/worksheets/sheet${String(n)}.xml`)) n++;
    const path = `xl/worksheets/sheet${String(n)}.xml`;
    this.zip.set(path, xml);

    const rels = this.zip.text('xl/_rels/workbook.xml.rels');
    const used = new Set(elements(rels, 'Relationship').map((r) => attribute(r.open, 'Id')));
    let r = 1;
    while (used.has(`rId${String(r)}`)) r++;
    const id = `rId${String(r)}`;
    this.zip.set(
      'xl/_rels/workbook.xml.rels',
      rels.replace(
        '</Relationships>',
        () =>
          `<Relationship Id="${id}" Type="${REL}/worksheet" Target="worksheets/sheet${String(n)}.xml"/></Relationships>`,
      ),
    );
    const types = this.zip.text('[Content_Types].xml');
    this.zip.set(
      '[Content_Types].xml',
      types.replace(
        '</Types>',
        () => `<Override PartName="/${path}" ContentType="${TYPE}.worksheet+xml"/></Types>`,
      ),
    );

    let book = this.zip.text('xl/workbook.xml');
    // Some programs name the relationships on each sheet instead of once for the file.
    if (!/<workbook\s(?:[^>"]|"[^"]*")*?xmlns:r=/.test(book))
      book = book.replace(/<workbook(?=[\s>])/, () => `<workbook xmlns:r="${REL}"`);
    const ids = elements(book, 'sheet').map((s) => Number(attribute(s.open, 'sheetId') ?? 0));
    const tag = `<sheet name="${escapeXml(name)}" sheetId="${String(Math.max(0, ...ids) + 1)}" r:id="${id}"/>`;
    if (first) {
      book = book.replace(/<sheets>/, () => `<sheets>${tag}`);
      // Names that belong to one sheet say which by its place, and every place moved by one.
      book = book.replace(
        /(\slocalSheetId=")(\d+)"/g,
        (_, before: string, place: string) => `${before}${String(Number(place) + 1)}"`,
      );
    } else book = book.replace(/<\/sheets>/, () => `${tag}</sheets>`);
    this.zip.set('xl/workbook.xml', book);
    return { name, path };
  }

  /**
   * The file opens on this sheet, and on it alone (two selected sheets are edited together).
   * Every sheet opens in Excel's normal view: a file kept in Page Break Preview showed "Page 1"
   * and blue lines over the figures (owner, Jan 2027). Printing is the same either way.
   */
  show(sheet: Sheet): void {
    const all = this.sheets();
    for (const s of all) {
      const xml = this.xml(s);
      const view = /<sheetView(?=[\s>/])(?:[^>"]|"[^"]*")*>/.exec(xml)?.[0];
      if (!view) continue;
      let bare = view.replace(/\stabSelected="[^"]*"/, '');
      if (/\sview="pageBreakPreview"/.test(bare)) {
        // The preview has a zoom of its own; go back to the one of the normal view.
        const zoom = /\szoomScaleNormal="(\d+)"/.exec(bare)?.[1];
        bare = bare
          .replace(/\sview="pageBreakPreview"/, '')
          .replace(/\szoomScale="\d+"/, zoom && zoom !== '0' ? ` zoomScale="${zoom}"` : '');
      }
      const wanted =
        s.path === sheet.path ? bare.replace('<sheetView', '<sheetView tabSelected="1"') : bare;
      if (wanted !== view)
        this.setXml(
          s,
          xml.replace(view, () => wanted),
        );
    }
    const place = all.findIndex((s) => s.path === sheet.path);
    const book = this.zip.text('xl/workbook.xml');
    this.zip.set(
      'xl/workbook.xml',
      book
        .replace(/<workbookView(?=[\s>/])/, () => `<workbookView activeTab="${String(place)}"`)
        .replace(
          /(<workbookView activeTab="\d+")((?:[^>"]|"[^"]*")*)/,
          (_, start: string, rest: string) =>
            start + rest.replace(/\s(?:activeTab|firstSheet)="[^"]*"/g, ''),
        ),
    );
  }

  /** The file's bytes. Excel works every formula out again when it opens it. */
  save(): Buffer {
    let book = this.zip.text('xl/workbook.xml');
    book = book.replace(
      /<calcPr(?=[\s>/])((?:[^>"/]|"[^"]*")*)/,
      (_, rest: string) =>
        `<calcPr${rest.replace(/\sfullCalcOnLoad="[^"]*"/, '').trimEnd()} fullCalcOnLoad="1"`,
    );
    this.zip.set('xl/workbook.xml', book);
    // Excel's list of formula cells: made again by Excel, and wrong once a formula has moved.
    if (this.zip.has('xl/calcChain.xml')) {
      this.zip.delete('xl/calcChain.xml');
      for (const [part, tag] of [
        ['xl/_rels/workbook.xml.rels', 'Relationship'],
        ['[Content_Types].xml', 'Override'],
      ] as const) {
        let xml = this.zip.text(part);
        for (const e of elements(xml, tag))
          if (e.xml.includes('calcChain.xml')) xml = xml.replace(e.xml, '');
        this.zip.set(part, xml);
      }
    }
    return this.zip.write();
  }

  /** The text of a shared string, by its number. */
  string(index: number): string {
    this.strings ??= this.zip.has('xl/sharedStrings.xml')
      ? elements(this.zip.text('xl/sharedStrings.xml'), 'si').map((si) =>
          // Phonetic guides (rPh) are not part of the text.
          elements(si.inner.replace(/<rPh[\s>][\s\S]*?<\/rPh>/g, ''), 't')
            .map((t) => unescapeXml(t.inner))
            .join(''),
        )
      : [];
    return this.strings[index] ?? '';
  }

  /** The number of a cell style, added to the workbook the first time it is asked for. */
  style(s: CellStyle): number {
    const key = JSON.stringify(Object.entries(s).sort(([a], [b]) => a.localeCompare(b)));
    const known = this.made.get(key);
    if (known !== undefined) return known;
    const font = this.append(
      'fonts',
      'font',
      `<font>${s.bold ? '<b/>' : ''}${s.underline ? '<u/>' : ''}<sz val="${String(s.size ?? 11)}"/><color rgb="FF000000"/><name val="Arial"/><family val="2"/></font>`,
    );
    const fill = s.fill
      ? this.append(
          'fills',
          'fill',
          `<fill><patternFill patternType="solid"><fgColor rgb="FF${s.fill}"/><bgColor indexed="64"/></patternFill></fill>`,
        )
      : 0;
    const side = (name: string) => `<${name} style="thin"><color rgb="FF505050"/></${name}>`;
    const border = s.border
      ? this.append(
          'borders',
          'border',
          `<border>${['left', 'right', 'top', 'bottom'].map(side).join('')}<diagonal/></border>`,
        )
      : 0;
    const align = [
      s.align ? ` horizontal="${s.align}"` : '',
      s.middle ? ' vertical="center"' : '',
      s.upright ? ' textRotation="90"' : '',
      s.wrap ? ' wrapText="1"' : '',
    ].join('');
    const index = this.append(
      'cellXfs',
      'xf',
      `<xf numFmtId="${String(s.format ? this.format(s.format) : 0)}" fontId="${String(font)}" fillId="${String(fill)}" borderId="${String(border)}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align ? `<alignment${align}/>` : ''}</xf>`,
    );
    this.made.set(key, index);
    return index;
  }

  private format(code: string): number {
    const styles = this.zip.text('xl/styles.xml');
    const formats = elements(/<numFmts[\s>][\s\S]*?<\/numFmts>/.exec(styles)?.[0] ?? '', 'numFmt');
    const same = formats.find((f) => attribute(f.open, 'formatCode') === code);
    if (same) return Number(attribute(same.open, 'numFmtId'));
    // Numbers below 164 are Excel's own.
    const id = Math.max(163, ...formats.map((f) => Number(attribute(f.open, 'numFmtId')))) + 1;
    if (!/<numFmts[\s>]/.test(styles)) {
      this.zip.set(
        'xl/styles.xml',
        styles.replace(
          /<styleSheet(?:[^>"]|"[^"]*")*>/,
          (open) => `${open}<numFmts count="0"></numFmts>`,
        ),
      );
    }
    this.append(
      'numFmts',
      'numFmt',
      `<numFmt numFmtId="${String(id)}" formatCode="${escapeXml(code)}"/>`,
    );
    return id;
  }

  /** Adds one entry at the end of a list in the styles; returns its place. */
  private append(list: string, tag: string, xml: string): number {
    const styles = this.zip.text('xl/styles.xml');
    const block = new RegExp(`<${list}(?=[\\s>])(?:[^>"]|"[^"]*")*>([\\s\\S]*?)</${list}>`).exec(
      styles,
    );
    if (!block) throw new Error(`the styles have no ${list}`);
    const place = elements(block[1] ?? '', tag).length;
    const changed = block[0]
      .replace(/\scount="\d+"/, ` count="${String(place + 1)}"`)
      .replace(new RegExp(`</${list}>$`), () => `${xml}</${list}>`);
    this.zip.set(
      'xl/styles.xml',
      styles.replace(block[0], () => changed),
    );
    return place;
  }
}

// ---------------------------------------------------------------- cells

export interface Cell {
  /** The style's number. */
  style: number;
  /** What the cell shows: text, or a number as it is written (never rounded here). */
  value: string | null;
  kind: 'text' | 'number';
  /** A formula without its `=`; `value` is then its result. */
  formula?: string;
  /** The cell as it stands in the file, kept while nothing changes it. */
  raw?: string;
}

export interface Row {
  /** The attributes of the row's tag besides its number and its span. */
  attributes: string;
  cells: Map<number, Cell>;
}

export function readRows(book: Book, xml: string): Map<number, Row> {
  const data = /<sheetData>([\s\S]*?)<\/sheetData>/.exec(xml)?.[1];
  if (data === undefined) return new Map();
  const rows = new Map<number, Row>();
  for (const r of elements(data, 'row')) {
    const cells = new Map<number, Cell>();
    for (const c of elements(r.inner, 'c')) {
      const at = /^([A-Z]+)\d+$/.exec(attribute(c.open, 'r') ?? '');
      if (!at) throw new Error('a cell without a place');
      const type = attribute(c.open, 't') ?? 'n';
      const v = elements(c.inner, 'v')[0];
      const formula = elements(c.inner, 'f')[0];
      const inline = elements(c.inner, 't')
        .map((t) => unescapeXml(t.inner))
        .join('');
      const value =
        type === 'inlineStr'
          ? inline
          : v === undefined
            ? null
            : type === 's'
              ? book.string(Number(v.inner))
              : unescapeXml(v.inner);
      cells.set(columnNumber(at[1] ?? ''), {
        style: Number(attribute(c.open, 's') ?? 0),
        value,
        kind: type === 'n' ? 'number' : 'text',
        ...(formula ? { formula: unescapeXml(formula.inner) } : {}),
        raw: c.xml,
      });
    }
    const attributes = r.open
      .slice('<row'.length, -1)
      .replace(/\s(?:r|spans)="[^"]*"/g, '')
      .trim();
    rows.set(Number(attribute(r.open, 'r')), { attributes, cells });
  }
  return rows;
}

function cellXml(place: string, c: Cell): string {
  if (c.raw !== undefined) return c.raw;
  const open = `<c r="${place}" s="${String(c.style)}"`;
  const formula = c.formula === undefined ? '' : `<f>${escapeXml(c.formula)}</f>`;
  if (c.kind === 'number')
    return c.value === null && !formula
      ? `${open}/>`
      : `${open}>${formula}${c.value === null ? '' : `<v>${c.value}</v>`}</c>`;
  if (formula) return `${open} t="str">${formula}<v>${escapeXml(c.value ?? '')}</v></c>`;
  if (!c.value) return `${open}/>`;
  return `${open} t="inlineStr"><is><t xml:space="preserve">${escapeXml(c.value)}</t></is></c>`;
}

export function writeRows(rows: Map<number, Row>): string {
  return [...rows]
    .sort(([a], [b]) => a - b)
    .map(([n, row]) => {
      const cells = [...row.cells]
        .sort(([a], [b]) => a - b)
        .map(([c, cell]) => cellXml(`${columnName(c)}${String(n)}`, cell))
        .join('');
      return `<row r="${String(n)}"${row.attributes ? ` ${row.attributes}` : ''}>${cells}</row>`;
    })
    .join('');
}

export interface SheetParts {
  rows: Map<number, Row>;
  /** Width of each column from A. */
  widths: readonly number[];
  merges?: readonly string[];
  /** Rows kept in sight while scrolling. */
  freezeRows?: number;
  /** Everything after the merged cells: margins and paper. */
  page?: string;
}

/** A whole new sheet. */
export function sheetXml(s: SheetParts): string {
  const pane = s.freezeRows
    ? `<pane ySplit="${String(s.freezeRows)}" topLeftCell="A${String(s.freezeRows + 1)}" activePane="bottomLeft" state="frozen"/>`
    : '';
  const cols = s.widths
    .map((w, i) => {
      const n = String(i + 1);
      return `<col min="${n}" max="${n}" width="${String(w)}" customWidth="1"/>`;
    })
    .join('');
  return (
    `${DECLARATION}<worksheet xmlns="${MAIN}" xmlns:r="${REL}" xmlns:x14ac="http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="x14ac">` +
    `<sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="14.25"/><cols>${cols}</cols>` +
    `<sheetData>${writeRows(s.rows)}</sheetData>` +
    (s.merges && s.merges.length > 0
      ? `<mergeCells count="${String(s.merges.length)}">${s.merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>`
      : '') +
    (s.page ??
      '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape"/>') +
    '</worksheet>'
  );
}

/** A sheet name Excel accepts: at most 31 characters, without `[]:*?/\`. */
export const sheetName = (text: string): string =>
  text
    .replace(/[[\]:*?/\\]/g, ' ')
    .replace(/^'+|'+$/g, '')
    .trim()
    .slice(0, 31) || 'Report';
