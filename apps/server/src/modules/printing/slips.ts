/**
 * The two slips every order prints (owner's request, Jan 2027), laid out as the old till did:
 * "For Kitchen Only" and "For Customer Only", with the shop, the order number, the date and time,
 * and names with quantities. `SlipData` has no field for a price, a payment or a guest's details,
 * so none can reach either slip (AT-99).
 *
 * `picture` draws the old till's letters (Arial, and Copperplate for the shop's name) with the
 * fonts of the shop PC. `text` is the same slip in the printer's own letters: chosen in Settings,
 * and used by itself where the fonts are missing.
 */
import { EscPos, rule, twoCols, wrap } from './escpos.ts';
import { DotCanvas, textWidth, windowsFonts, type OutlineFont, type SlipFonts } from './glyphs.ts';
import type { PrintOptions } from './documents.ts';

export type SlipStyle = 'picture' | 'text';

export interface SlipData {
  audience: 'kitchen' | 'customer';
  shop: { name: string; addressLine: string | null; phone: string | null };
  orderNo: string;
  at: Date;
  /** Where the guest sits: the table, the location, or both; "Takeaway", "Delivery". */
  where: string;
  /** Kitchen only: items added to an order it has already, or taken off it. */
  change: 'addition' | 'correction' | 'void' | null;
  lines: {
    qty: number;
    item: string;
    variant: string;
    modifiers: string[];
    notes: string | null;
  }[];
}

const TITLE = { kitchen: 'For Kitchen Only', customer: 'For Customer Only' } as const;
const CHANGE = { addition: 'ADDED TO ORDER', correction: 'CORRECTION', void: 'ORDER CANCELLED' };
const FOOTER = ['Your Order will be served Shortly!', 'Thank You!'];

/** 28/12/2026 and 11:47:59PM, as the old till wrote them. */
export function slipClock(at: Date, timeZone: string): { date: string; time: string } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h12',
    })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  ) as Record<string, string>;
  const part = (k: string) => p[k] ?? '';
  return {
    date: `${part('day')}/${part('month')}/${part('year')}`,
    time: `${part('hour')}:${part('minute')}:${part('second')}${part('dayPeriod').toUpperCase()}`,
  };
}

/** "Ph: 0923…", unless the owner's own text says so already. */
const phoneLine = (phone: string) => (/^\s*[+\d(]/.test(phone) ? `Ph: ${phone}` : phone);

/** The one size most items have goes without saying. */
const itemName = (l: SlipData['lines'][number]) =>
  /^regular$/i.test(l.variant.trim()) ? l.item : `${l.item} ${l.variant}`;

const details = (l: SlipData['lines'][number]) => [
  ...l.modifiers.map((m) => `+ ${m}`),
  ...(l.notes ? [`Note: ${l.notes}`] : []),
];

const takenOff = (s: SlipData) => s.change === 'correction' || s.change === 'void';

export function renderSlip(
  s: SlipData,
  o: PrintOptions,
  style: SlipStyle,
  fonts: SlipFonts | null = style === 'picture' ? windowsFonts() : null,
): Buffer {
  if (style === 'text' || !fonts) return textSlip(s, o);
  let picture: DotCanvas;
  try {
    picture = drawSlip(s, o, fonts);
  } catch {
    // A damaged font can open and fail only at a letter: a plain slip, not a stopped printer.
    return textSlip(s, o);
  }
  return new EscPos().picture(picture).cut(o.canCut).bytes();
}

// ---------------------------------------------------------------- the printer's own letters

function textSlip(s: SlipData, o: PrintOptions): Buffer {
  const w = o.width;
  const doc = new EscPos();
  const { date, time } = slipClock(s.at, o.timeZone);
  doc.align('center');
  if (o.copyNo > 1)
    doc
      .bold(true)
      .line(`*** REPRINT #${String(o.copyNo)} ***`)
      .bold(false);
  doc.bold(true).size({ width: true });
  for (const text of wrap(s.shop.name.toUpperCase(), Math.floor(w / 2))) doc.line(text);
  doc.size({}).bold(false);
  for (const text of s.shop.addressLine ? wrap(s.shop.addressLine, w) : []) doc.line(text);
  for (const text of s.shop.phone ? wrap(phoneLine(s.shop.phone), w) : []) doc.line(text);
  doc.align('left').bold(true);
  doc.line(twoCols(`Order No: ${s.orderNo}`, date, w));
  doc.line(twoCols(TITLE[s.audience], time, w));
  for (const text of wrap(`Location: ${s.where}`, w)) doc.line(text);
  if (s.change) doc.line(`*** ${CHANGE[s.change]} ***`);
  doc.bold(false).line(rule(w));
  doc
    .bold(true)
    .line(twoCols('Name', 'Qty', w))
    .bold(false)
    .line(rule(w));
  for (const l of s.lines) {
    const names = wrap(`${takenOff(s) ? 'CANCEL ' : ''}${itemName(l)}`, w - 6);
    names.forEach((text, i) => doc.line(i === 0 ? twoCols(text, String(l.qty), w) : `  ${text}`));
    for (const d of details(l)) for (const text of wrap(d, w - 4, '  ')) doc.line(`    ${text}`);
  }
  doc.line(rule(w));
  if (!takenOff(s)) {
    doc.align('center').bold(true);
    for (const line of FOOTER) for (const text of wrap(line, w)) doc.line(text);
    doc.bold(false).align('left');
  }
  return doc.cut(o.canCut).bytes();
}

// ---------------------------------------------------------------- the old till's letters

/** Words to lines no wider than `width` dots; a word too long for a line is broken. */
function fit(font: OutlineFont, size: number, text: string, width: number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(/[ \t\r\n]+/).filter(Boolean)) {
    const joined = current ? `${current} ${word}` : word;
    if (textWidth(font, size, joined) <= width) {
      current = joined;
      continue;
    }
    if (current) lines.push(current);
    current = '';
    for (const ch of word) {
      if (current && textWidth(font, size, current + ch) > width) {
        lines.push(current);
        current = '';
      }
      current += ch;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Sizes and distances measured on the old till's slip (28 December 2026), in dots of the 80 mm
 * paper (576 across, 8 to the millimetre). Narrower paper gets them smaller in proportion.
 */
export function drawSlip(s: SlipData, o: PrintOptions, f: SlipFonts): DotCanvas {
  const width = o.width * 12;
  const k = Math.min(1, Math.max(0.72, width / 576));
  const px = (n: number) => Math.round(n * k);
  const c = new DotCanvas(width);
  let y = 0; // the baseline of the line last written

  const centred = (font: OutlineFont, size: number, text: string, gap: number, next = gap) => {
    fit(font, px(size), text, width).forEach((line, i) => {
      y += px(i === 0 ? gap : next);
      c.text(font, px(size), (width - textWidth(font, px(size), line)) / 2, y, line);
    });
  };
  /** The left text (wrapped if it must be), with `right` against the edge of its first line. */
  const pair = (
    left: string,
    right: string,
    gap: number,
    by: { left?: OutlineFont; right?: OutlineFont; indent?: number; size?: number; next?: number },
  ) => {
    const font = by.left ?? f.regular;
    const size = px(by.size ?? 28);
    const indent = px(by.indent ?? 0);
    const rightFont = by.right ?? f.regular;
    const rightWidth = right ? textWidth(rightFont, px(28), right) : 0;
    fit(font, size, left, width - indent - (right ? rightWidth + px(16) : 0)).forEach((line, i) => {
      y += px(i === 0 ? gap : (by.next ?? 32));
      c.text(font, size, indent, y, line);
      if (i === 0 && right) c.text(rightFont, px(28), width - rightWidth, y, right);
    });
  };

  if (o.copyNo > 1) centred(f.bold, 28, `*** REPRINT #${String(o.copyNo)} ***`, 28);
  // The old till's name line: capitals and small capitals. Copperplate's small letters are such.
  shopName(c, f, s.shop.name, width, px, (gap) => (y += px(o.copyNo > 1 ? gap + 14 : gap)));
  if (s.shop.addressLine) centred(f.regular, 21, s.shop.addressLine, 28, 24);
  if (s.shop.phone) centred(f.regular, 21, phoneLine(s.shop.phone), 27, 24);

  const { date, time } = slipClock(s.at, o.timeZone);
  pair(`Order No:\u00a0\u00a0 ${s.orderNo}`, date, 42, { left: f.bold });
  pair(TITLE[s.audience], time, 46, { left: f.bold, size: 33, indent: 18 });
  pair(`Location: ${s.where}`, '', 40, { left: f.bold });
  if (s.change) pair(`*** ${CHANGE[s.change]} ***`, '', 38, { left: f.bold });
  y += px(11);
  c.rule(y, 1);
  pair('Name', 'Qty', 33, { left: f.bold, right: f.bold });
  y += px(6);
  c.rule(y, 3);
  s.lines.forEach((l, i) => {
    pair(`${takenOff(s) ? 'CANCEL ' : ''}${itemName(l)}`, String(l.qty), i === 0 ? 36 : 45, {
      left: takenOff(s) ? f.bold : f.regular,
    });
    for (const d of details(l)) pair(d, '', 30, { size: 24, indent: 24, next: 27 });
  });
  y += px(22);
  c.rule(y, 3);
  if (!takenOff(s))
    for (const [i, line] of FOOTER.entries()) centred(f.bold, 29, line, i === 0 ? 44 : 42, 32);
  y += px(60);
  c.rule(y, 1, 4);
  c.extendTo(y + px(8));
  return c;
}

function shopName(
  c: DotCanvas,
  f: SlipFonts,
  name: string,
  width: number,
  px: (n: number) => number,
  down: (gap: number) => number,
): void {
  const copperplate = f.title !== f.bold;
  // Without Copperplate: Arial Bold, first letters large and the rest as small capitals.
  const parts = (text: string, size: number) =>
    copperplate
      ? [{ text, size }]
      : Array.from(text).map((ch, i) => ({
          text: ch.toUpperCase(),
          size: i === 0 || text[i - 1] === ' ' ? size : Math.round(size * 0.8),
        }));
  const wide = (text: string, size: number) =>
    parts(text, size).reduce((sum, p) => sum + textWidth(f.title, p.size, p.text), 0);
  const text = name.replace(/\S+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  let size = px(37);
  while (size > px(20) && wide(text, size) > width) size -= 1;
  let x = Math.max(0, (width - wide(text, size)) / 2);
  const baseline = down(30);
  for (const p of parts(text, size)) {
    c.text(f.title, p.size, x, baseline, p.text);
    x += textWidth(f.title, p.size, p.text);
  }
}
