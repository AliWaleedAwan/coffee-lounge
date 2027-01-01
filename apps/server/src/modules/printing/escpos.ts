/**
 * ESC/POS bytes for an 80 mm receipt printer (PRINTING_HARDWARE.md §3): Font A, 48
 * characters a line, code page CP437 (to be confirmed on the self-test page), partial cut.
 * Only the common Epson subset is used, so any compatible printer understands it.
 * Text that CP437 cannot show becomes plain ASCII ("×" → "x") or "?": never control bytes.
 */

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

/** CP437 0x80–0xFF. */
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
// Every CP437 character is one code point, so a code-point split is exact here.
const HIGH = new Map(Array.from(CP437_HIGH, (ch, i) => [ch, 0x80 + i]));
const FALLBACK: Record<string, string> = {
  '×': 'x',
  '–': '-',
  '—': '-',
  '‘': "'",
  '’': "'",
  '“': '"',
  '”': '"',
  '…': '...',
  '✓': 'v',
  '•': '·',
};

/** Printable text only: control characters (and anything CP437 lacks) never reach the printer. */
export function toPrintable(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x20 && code < 0x7f) out += ch;
    else if (HIGH.has(ch)) out += ch;
    else if (FALLBACK[ch] !== undefined) out += FALLBACK[ch];
    else if (code < 0x20 || (code >= 0x7f && code < 0xa0)) out += ' ';
    else out += '?';
  }
  return out;
}

function encode(text: string): number[] {
  const bytes: number[] = [];
  for (const ch of toPrintable(text)) {
    const code = ch.codePointAt(0) ?? 0x3f;
    bytes.push(code < 0x80 ? code : (HIGH.get(ch) ?? 0x3f));
  }
  return bytes;
}

/** Opens a drawer on the printer's RJ11 port: ESC p, pin 2, 50 ms on, 500 ms off (step 8.7). */
export const DRAWER_PULSE = Buffer.from([ESC, 0x70, 0, 25, 250]);

export type Align = 'left' | 'center' | 'right';

/** One printed line as the paper shows it: for on-screen previews (receipt design). */
export interface PreviewLine {
  text: string;
  align: Align;
  bold: boolean;
  wide: boolean;
  tall: boolean;
  /** How many times wider and taller than normal: 1 to 4. */
  scaleX: number;
  scaleY: number;
}

/** A 1-bit picture (rows of bytes, top bit left, 1 = black), printed as a raster image. */
export interface RasterImage {
  width: number;
  height: number;
  data: Buffer;
}

const BAND_ROWS = 64;

/**
 * White paper under the last line: 10 mm at 8 dots to the millimetre. The shop's printer cuts
 * right under what it printed last, through the last line at times (photo, 30 Dec 2026). The
 * white at the top of a slip is the way from the print head to the knife; no command removes it.
 */
const FOOT_DOTS = 80;

export class EscPos {
  private readonly out: number[] = [ESC, 0x40, ESC, 0x74, 0]; // initialise; code page 0 = CP437
  private readonly shown: PreviewLine[] = [];
  private state = {
    align: 'left' as Align,
    bold: false,
    wide: false,
    tall: false,
    scaleX: 1,
    scaleY: 1,
  };

  line(text = ''): this {
    this.out.push(...encode(text), LF);
    this.shown.push({ text: toPrintable(text), ...this.state });
    return this;
  }

  bold(on: boolean): this {
    this.out.push(ESC, 0x45, on ? 1 : 0);
    this.state.bold = on;
    return this;
  }

  /** Larger text, up to four times (GS !); `true` is double. */
  size(by: { width?: boolean | number; height?: boolean | number }): this {
    const times = (v: boolean | number | undefined) => (v === true ? 2 : !v ? 1 : v);
    const x = times(by.width);
    const y = times(by.height);
    this.out.push(GS, 0x21, ((x - 1) << 4) | (y - 1));
    Object.assign(this.state, { wide: x > 1, tall: y > 1, scaleX: x, scaleY: y });
    return this;
  }

  /** A picture (GS v 0). Not in `preview()`: the screen draws it from the same bits. */
  raster(image: RasterImage): this {
    const rowBytes = Math.ceil(image.width / 8);
    this.out.push(GS, 0x76, 0x30, 0, rowBytes & 0xff, rowBytes >> 8);
    this.out.push(image.height & 0xff, image.height >> 8, ...image.data, LF);
    return this;
  }

  /**
   * A whole slip as a picture, sent in low bands: printers with little memory take those, and
   * without a line feed between them no white gap shows.
   */
  picture(image: RasterImage): this {
    const rowBytes = Math.ceil(image.width / 8);
    for (let y = 0; y < image.height; y += BAND_ROWS) {
      const rows = Math.min(BAND_ROWS, image.height - y);
      this.out.push(GS, 0x76, 0x30, 0, rowBytes & 0xff, rowBytes >> 8, rows & 0xff, rows >> 8);
      this.out.push(...image.data.subarray(y * rowBytes, (y + rows) * rowBytes));
    }
    return this;
  }

  align(a: Align): this {
    this.out.push(ESC, 0x61, a === 'left' ? 0 : a === 'center' ? 1 : 2);
    this.state.align = a;
    return this;
  }

  /** The lines printed so far, with their alignment and emphasis. */
  preview(): PreviewLine[] {
    return this.shown.map((l) => ({ ...l }));
  }

  feed(lines: number): this {
    this.out.push(ESC, 0x64, Math.max(0, Math.min(255, lines)));
    return this;
  }

  /**
   * White under the last line (ESC J), on past the knife, then a partial cut (GS V 66 n): the
   * slip hangs by a point and comes off with a light pull, so two in a row never print as one.
   */
  cut(canCut: boolean): this {
    if (canCut) this.out.push(ESC, 0x4a, FOOT_DOTS, GS, 0x56, 66, 3);
    else this.feed(5);
    return this;
  }

  bytes(): Buffer {
    return Buffer.from(this.out);
  }
}

/** The picture without the white rows above and below it: they only cost paper. */
export function trimRows(image: RasterImage): RasterImage {
  const rowBytes = Math.ceil(image.width / 8);
  const white = (y: number) =>
    image.data.subarray(y * rowBytes, (y + 1) * rowBytes).every((b) => b === 0);
  let top = 0;
  let end = image.height;
  while (top < end && white(top)) top += 1;
  while (end > top && white(end - 1)) end -= 1;
  if (top === end) return image;
  return {
    width: image.width,
    height: end - top,
    data: image.data.subarray(top * rowBytes, end * rowBytes),
  };
}

// ---------------------------------------------------------------- layout helpers

/** `left` and `right` on one line of `width`, right flush; `left` is cut if both do not fit. */
export function twoCols(left: string, right: string, width: number): string {
  const r = toPrintable(right);
  const room = Math.max(0, width - r.length - 1);
  const l = toPrintable(left);
  const shown = l.length > room ? l.slice(0, Math.max(0, room)) : l;
  return shown + ' '.repeat(Math.max(1, width - shown.length - r.length)) + r;
}

/** Words wrapped at `width`; continuation lines start with `indent`. Long words are split. */
export function wrap(text: string, width: number, indent = ''): string[] {
  const lines: string[] = [];
  let current = '';
  const limit = () => Math.max(1, lines.length === 0 ? width : width - indent.length);
  for (const word of toPrintable(text).split(/\s+/).filter(Boolean)) {
    let rest = word;
    while (rest !== '') {
      const joined = current === '' ? rest : `${current} ${rest}`;
      if (joined.length <= limit()) {
        current = joined;
        rest = '';
      } else if (current !== '') {
        lines.push(current);
        current = '';
      } else {
        lines.push(rest.slice(0, limit()));
        rest = rest.slice(limit());
      }
    }
  }
  if (current !== '' || lines.length === 0) lines.push(current);
  return lines.map((l, i) => (i === 0 ? l : indent + l));
}

export const rule = (width: number, ch = '-') => ch.repeat(width);

/** "1300.00" → "1,300.00". */
export function amount(value: string): string {
  const negative = value.startsWith('-');
  const [whole = '0', fraction = '00'] = value.replace('-', '').split('.');
  return `${negative ? '-' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction.padEnd(2, '0')}`;
}

/** `left` and `right` on one line if they fit; otherwise `left` (wrapped), then `right` flush right. */
export function columns(left: string, right: string, width: number): string[] {
  const l = toPrintable(left);
  const r = toPrintable(right);
  if (l.length + r.length + 1 <= width) return [twoCols(l, r, width)];
  return [...wrap(l, width), ...(r ? [r.padStart(width)] : [])];
}
