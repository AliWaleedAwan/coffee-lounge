/**
 * Fits the whole menu on the cashier's screen (owner's request, Jan 2027): every category is a
 * column with its name on top and its items beneath, and nothing scrolls. One row of columns
 * when there is room; with more categories than that the columns go on in a second, third …
 * row. A long category takes several columns side by side. The order of the menu is kept.
 */
export interface MenuRow {
  /** Places of the categories in the list given, in order, and how many columns each takes. */
  groups: { index: number; columns: number }[];
  /** Columns in this row. */
  columns: number;
  /** Items beneath each other in this row. */
  lines: number;
}

export interface MenuFit {
  rows: MenuRow[];
  tileHeight: number;
  fontSize: number;
  /** False on a screen too small for the menu: the items then scroll up and down. */
  fits: boolean;
}

export const HEADING = 22;
export const GAP = 2;
/** Two lines of text, and large enough to press; used only when the menu needs it. */
const SMALLEST = { width: 52, height: 24 };
const SCROLLING = { width: 72, height: 34 };
const TALLEST = 64;

/** The fewest lines that put these categories side by side in `columns`, or null. */
function linesFor(counts: readonly number[], columns: number): number | null {
  if (counts.length > columns) return null;
  for (let lines = 1; ; lines += 1) {
    if (counts.reduce((sum, n) => sum + Math.ceil(n / lines), 0) <= columns) return lines;
  }
}

/** The split into rows that is lowest in all, for a number of columns across. */
function split(counts: readonly number[], columns: number): MenuRow[] {
  const nominal = 36;
  const best: { height: number; from: number; lines: number }[] = [
    { height: 0, from: 0, lines: 0 },
  ];
  for (let to = 1; to <= counts.length; to += 1) {
    let here = { height: Infinity, from: to - 1, lines: 0 };
    for (let from = to - 1; from >= 0; from -= 1) {
      const lines = linesFor(counts.slice(from, to), columns);
      if (lines === null) break;
      const height = (best[from]?.height ?? Infinity) + HEADING + 2 * GAP + lines * (nominal + GAP);
      if (height < here.height) here = { height, from, lines };
    }
    best.push(here);
  }
  const rows: MenuRow[] = [];
  for (let to = counts.length; to > 0; to = best[to]?.from ?? 0) {
    const { from, lines } = best[to] ?? { from: 0, lines: 1 };
    const groups = counts.slice(from, to).map((n, i) => ({
      index: from + i,
      columns: Math.ceil(n / lines),
    }));
    rows.unshift({ groups, lines, columns: groups.reduce((sum, g) => sum + g.columns, 0) });
  }
  return rows;
}

/** `counts`: the items of each category, none empty. Width and height in pixels. */
export function fitMenu(counts: readonly number[], width: number, height: number): MenuFit {
  let chosen: { fit: MenuFit; score: number } | null = null;
  const most = Math.max(1, Math.floor((width + GAP) / (SMALLEST.width + GAP)));
  const items = counts.reduce((a, b) => a + b, 0);
  for (let columns = 1; columns <= Math.min(most, Math.max(items, 1)); columns += 1) {
    const rows = split(counts, columns);
    const lines = rows.reduce((sum, r) => sum + r.lines, 0);
    const room = height - rows.length * (HEADING + GAP) - Math.max(0, rows.length - 1) * GAP;
    const tileHeight = Math.min(TALLEST, Math.floor(room / lines) - GAP);
    if (tileHeight < SMALLEST.height) continue;
    const tileWidth = (width + GAP) / Math.max(...rows.map((r) => r.columns)) - GAP;
    // Width and height count alike; from a comfortable size on, fewer rows are better.
    const score = Math.min(tileWidth / 2, tileHeight, 48);
    if (
      !chosen ||
      score > chosen.score ||
      (score === chosen.score && rows.length < chosen.fit.rows.length)
    ) {
      chosen = {
        score,
        fit: { rows, tileHeight, fontSize: fontFor(tileWidth, tileHeight), fits: true },
      };
    }
  }
  if (chosen) return chosen.fit;
  const columns = Math.max(1, Math.floor((width + GAP) / (SCROLLING.width + GAP)));
  return {
    rows: split(counts, columns),
    tileHeight: SCROLLING.height,
    fontSize: 10.5,
    fits: false,
  };
}

const fontFor = (width: number, height: number): number =>
  Math.round(Math.min(14, Math.max(9.5, Math.min(width / 6.5, height / 3.1))) * 2) / 2;
