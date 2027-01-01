/**
 * Letters as dots, for slips that must look like the old till's (owner's request, Jan 2027): the
 * old till printed Arial and Copperplate through Windows, and a receipt printer has neither. The
 * outlines come from the fonts Windows has installed on the shop PC; nothing is shipped. Without
 * them `windowsFonts()` is null and the slip prints in the printer's own letters.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as fontkit from 'fontkit';

export interface PathCommand {
  command: 'moveTo' | 'lineTo' | 'quadraticCurveTo' | 'bezierCurveTo' | 'closePath';
  args: number[];
}

/** What drawing needs of a font: outlines and widths, in units of `unitsPerEm`. */
export interface OutlineFont {
  unitsPerEm: number;
  glyphsForString(text: string): { advanceWidth: number; path: { commands: PathCommand[] } }[];
}

export interface SlipFonts {
  regular: OutlineFont;
  bold: OutlineFont;
  /** The shop's name; Arial Bold where Copperplate is not installed. */
  title: OutlineFont;
}

let cached: SlipFonts | null | undefined;

export function windowsFonts(): SlipFonts | null {
  if (cached !== undefined) return cached;
  const folder = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'Fonts');
  const open = (file: string): OutlineFont | null => {
    const path = join(folder, file);
    if (!existsSync(path)) return null;
    try {
      return fontkit.openSync(path) as OutlineFont;
    } catch {
      return null; // damaged, or not readable by the service's account
    }
  };
  const regular = open('arial.ttf');
  const bold = open('arialbd.ttf');
  cached = regular && bold ? { regular, bold, title: open('COPRGTB.TTF') ?? bold } : null;
  return cached;
}

/** Straight pieces for each curve: more than a slip's letters can show. */
const CURVE_STEPS = 8;
/** Sample rows in each dot row. */
const ROWS = 5;

type Edge = [x0: number, y0: number, x1: number, y1: number];

/** A black-and-white picture, `width` dots across; it grows downwards as it is drawn on. */
export class DotCanvas {
  readonly width: number;
  height = 0;
  private readonly rowBytes: number;
  private bits = Buffer.alloc(0);

  constructor(width: number) {
    this.width = width;
    this.rowBytes = Math.ceil(width / 8);
  }

  get data(): Buffer {
    return this.bits.subarray(0, this.height * this.rowBytes);
  }

  extendTo(height: number): void {
    const needed = height * this.rowBytes;
    if (needed > this.bits.length) {
      const bigger = Buffer.alloc(Math.max(needed, this.bits.length * 2));
      this.bits.copy(bigger);
      this.bits = bigger;
    }
    this.height = Math.max(this.height, height);
  }

  dot(x: number, y: number): void {
    if (x < 0 || x >= this.width || y < 0) return;
    this.extendTo(y + 1);
    const i = y * this.rowBytes + (x >> 3);
    this.bits[i] = (this.bits[i] ?? 0) | (0x80 >> (x & 7));
  }

  isBlack(x: number, y: number): boolean {
    return ((this.bits[y * this.rowBytes + (x >> 3)] ?? 0) & (0x80 >> (x & 7))) !== 0;
  }

  /** A line across; `step` > 1 leaves gaps (the dotted line at the foot). */
  rule(y: number, thickness: number, step = 1): void {
    for (let dy = 0; dy < thickness; dy++)
      for (let x = 0; x < this.width; x += step) this.dot(x, y + dy);
  }

  /** Text with its left edge at `x`, standing on `baseline`, `size` dots to the em. */
  text(font: OutlineFont, size: number, x: number, baseline: number, text: string): void {
    const scale = size / font.unitsPerEm;
    let pen = x;
    for (const glyph of font.glyphsForString(text)) {
      this.fill(edgesOf(glyph.path.commands, scale, Math.round(pen), baseline));
      pen += glyph.advanceWidth * scale;
    }
  }

  /** Fills an outline (non-zero winding, as TrueType wants); a dot is black when half covered. */
  private fill(edges: Edge[]): void {
    if (edges.length === 0) return;
    const ys = edges.flatMap((e) => [e[1], e[3]]);
    const xs = edges.flatMap((e) => [e[0], e[2]]);
    const top = Math.floor(Math.min(...ys));
    const bottom = Math.ceil(Math.max(...ys));
    const left = Math.floor(Math.min(...xs));
    const columns = Math.ceil(Math.max(...xs)) - left + 1;
    for (let y = top; y < bottom; y++) {
      const cover = new Float64Array(columns);
      for (let s = 0; s < ROWS; s++) {
        const at = y + (s + 0.5) / ROWS;
        const crossings: { x: number; turn: number }[] = [];
        for (const [x0, y0, x1, y1] of edges) {
          if (y0 <= at === y1 <= at) continue;
          crossings.push({ x: x0 + ((at - y0) * (x1 - x0)) / (y1 - y0), turn: y1 > y0 ? 1 : -1 });
        }
        crossings.sort((a, b) => a.x - b.x);
        let winding = 0;
        crossings.forEach((c, i) => {
          winding += c.turn;
          const next = crossings[i + 1];
          if (winding === 0 || !next) return;
          for (let col = Math.floor(c.x) - left; col <= Math.floor(next.x) - left; col++) {
            const inside = Math.min(next.x, left + col + 1) - Math.max(c.x, left + col);
            if (inside > 0) cover[col] = (cover[col] ?? 0) + inside;
          }
        });
      }
      cover.forEach((c, col) => {
        if (c >= ROWS / 2) this.dot(left + col, y);
      });
    }
  }
}

export function textWidth(font: OutlineFont, size: number, text: string): number {
  const units = font.glyphsForString(text).reduce((sum, g) => sum + g.advanceWidth, 0);
  return (units * size) / font.unitsPerEm;
}

function edgesOf(commands: PathCommand[], scale: number, x: number, baseline: number): Edge[] {
  const edges: Edge[] = [];
  let at: [number, number] = [0, 0];
  let start: [number, number] = [0, 0];
  const line = (to: [number, number]) => {
    edges.push([
      x + at[0] * scale,
      baseline - at[1] * scale,
      x + to[0] * scale,
      baseline - to[1] * scale,
    ]);
    at = to;
  };
  for (const { command, args } of commands) {
    const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = args;
    const from = at;
    if (command === 'moveTo') {
      at = [a, b];
      start = at;
    } else if (command === 'lineTo') line([a, b]);
    else if (command === 'closePath') line(start);
    else
      for (let i = 1; i <= CURVE_STEPS; i++) {
        const t = i / CURVE_STEPS;
        const u = 1 - t;
        line(
          command === 'quadraticCurveTo'
            ? [
                u * u * from[0] + 2 * u * t * a + t * t * c,
                u * u * from[1] + 2 * u * t * b + t * t * d,
              ]
            : [
                u ** 3 * from[0] + 3 * u * u * t * a + 3 * u * t * t * c + t ** 3 * e,
                u ** 3 * from[1] + 3 * u * u * t * b + 3 * u * t * t * d + t ** 3 * f,
              ],
        );
      }
  }
  return edges;
}
