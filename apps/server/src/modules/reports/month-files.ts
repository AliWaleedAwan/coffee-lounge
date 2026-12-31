/**
 * The day-wise sale and purchase files (owner's request, Dec 2026): Excel files that stay in a
 * folder the owner chose, one sheet a month, one row a day. Pressing the button writes today's
 * business day, as often as it is pressed. It reads from the database only the days that are
 * not finished in the file: today, the last day written before it was over, days nobody
 * pressed the button on, and days whose purchase was reversed since. Finished days stay as
 * they are: sales and refunds never change after their day (each counts on its own date).
 *
 * What was written is kept in `cl.report_month_days`, in the same transaction, so a lost or
 * moved file is filled again from there.
 */
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, open, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Decimal } from '@cl/shared';
import type pg from 'pg';
import { z } from 'zod';
import { writeAudit, type AuditContext } from '../../platform/audit.ts';
import type { Queryable } from '../../platform/db/pool.ts';
import { withTransaction } from '../../platform/db/tx.ts';
import { AppError } from '../../platform/errors.ts';
import { readSetting } from '../../platform/settings.ts';
import { LINES, salesByDay, salesParams } from './kpi.ts';
import {
  monthOfSheet,
  readMonth,
  writeDays,
  type DayAmounts,
  type DayToWrite,
  type MonthBook,
  type MonthTable,
} from './month-sheet.ts';
import { addDays, datesOf, monthOf } from './periods.ts';
import { Book } from './xlsx/book.ts';

export interface MonthFile extends MonthBook {
  key: string;
  label: string;
  /** Its name in the folder. The first two are the shop's own files, which are continued. */
  fileName: string;
  folder: 'reports.sale_folder' | 'reports.purchase_folder';
  permission: 'reports.sales' | 'reports.inventory';
}

export const MONTH_FILES: readonly MonthFile[] = [
  {
    key: 'category-sale',
    label: 'Day-wise sale by category',
    fileName: 'Items Wise Sale Details.xlsx',
    title: 'ITEMS WISE SALE DETAIL',
    kind: 'sale',
    by: 'category',
    folder: 'reports.sale_folder',
    permission: 'reports.sales',
  },
  {
    key: 'item-sale',
    label: 'Day-wise sale by item',
    fileName: 'Each Item Sale Details.xlsx',
    title: 'EACH ITEM SALE DETAIL',
    kind: 'sale',
    by: 'item',
    folder: 'reports.sale_folder',
    permission: 'reports.sales',
  },
  {
    key: 'category-purchase',
    label: 'Day-wise purchase by category',
    fileName: 'Items Wise Purchase Details.xlsx',
    title: 'ITEMS WISE PURCHASE DETAIL',
    kind: 'purchase',
    by: 'category',
    folder: 'reports.purchase_folder',
    permission: 'reports.inventory',
  },
  {
    key: 'item-purchase',
    label: 'Day-wise purchase by item',
    fileName: 'Each Item Purchase Details.xlsx',
    title: 'EACH ITEM PURCHASE DETAIL',
    kind: 'purchase',
    by: 'item',
    folder: 'reports.purchase_folder',
    permission: 'reports.inventory',
  },
];

/** Every one of them shows purchase costs, so reading one needs this too. */
export const MONTH_FILE_COSTS = 'inventory.cost_view';

const MAX_FILE = 50 * 1024 * 1024;

// ---------------------------------------------------------------- figures

async function saleColumns(db: Queryable, by: MonthBook['by'], from: string, to: string) {
  const { rows } = await db.query<{ d: string; name: string; amount: string }>(
    by === 'category'
      ? `WITH ${LINES}
         SELECT d::text, category AS name, sum(gross)::text AS amount FROM ln GROUP BY d, category`
      : // Two items may share a name: then each says its category.
        `WITH ${LINES}
         SELECT ln.d::text,
                CASE WHEN (SELECT count(*) FROM cl.menu_items x WHERE lower(x.name) = lower(ln.item)) > 1
                     THEN ln.item || ' (' || ln.category || ')' ELSE ln.item END AS name,
                sum(ln.gross)::text AS amount
           FROM ln GROUP BY ln.d, 2 ORDER BY ln.d, 2`,
    salesParams({ from, to }),
  );
  return rows;
}

async function purchaseColumns(db: Queryable, by: MonthBook['by'], from: string, to: string) {
  const name =
    by === 'category'
      ? `COALESCE(NULLIF(btrim(i.category), ''), 'Mixed')`
      : `CASE WHEN (SELECT count(*) FROM cl.inventory_items x WHERE lower(x.name) = lower(i.name)) > 1
              THEN i.name || ' (' || i.sku || ')' ELSE i.name END`;
  const { rows } = await db.query<{ d: string; name: string; amount: string }>(
    `SELECT r.business_date::text AS d, ${name} AS name, sum(l.line_cost)::text AS amount
       FROM cl.purchase_receipts r
       JOIN cl.purchase_receipt_lines l ON l.receipt_id = r.id
       JOIN cl.inventory_items i ON i.id = l.item_id
      WHERE r.status = 'posted' AND r.business_date BETWEEN $1::date AND $2::date
      GROUP BY 1, 2 ORDER BY 1, 2`,
    [from, to],
  );
  return rows;
}

/**
 * The days from one date to another. On a sale file the headings hold sales at menu price;
 * Discount is every discount, free item and refund of the day, so Total sale is the net sales
 * of the "Sales by day" report. Purchase is what the purchase file says for the day.
 */
export async function amountsOf(
  db: Queryable,
  file: Pick<MonthFile, 'kind' | 'by'>,
  from: string,
  to: string,
): Promise<Map<string, DayAmounts>> {
  const days = new Map<string, DayAmounts>(datesOf({ from, to }).map((d) => [d, { columns: {} }]));
  const fill = (rows: { d: string; name: string; amount: string }[]) => {
    for (const r of rows) {
      const day = days.get(r.d);
      if (day)
        day.columns[r.name] = new Decimal(day.columns[r.name] ?? 0).plus(r.amount).toString();
    }
  };
  if (file.kind === 'purchase') {
    fill(await purchaseColumns(db, file.by, from, to));
    return days;
  }
  fill(await saleColumns(db, file.by, from, to));
  for (const r of await salesByDay(db, { from, to })) {
    const day = days.get(String(r['date']));
    if (day) day.discount = new Decimal(r['discounts'] ?? 0).plus(r['refunds'] ?? 0).toString();
  }
  for (const day of days.values()) day.purchase = '0';
  for (const r of await purchaseColumns(db, 'category', from, to)) {
    const day = days.get(r.d);
    if (day) day.purchase = new Decimal(day.purchase ?? 0).plus(r.amount).toString();
  }
  return days;
}

/** The columns a first category file starts with: every category in use, in menu order. */
async function firstColumns(db: Queryable, file: MonthFile): Promise<string[]> {
  if (file.by === 'item') return [];
  const { rows } = await db.query<{ name: string }>(
    file.kind === 'sale'
      ? `SELECT name FROM cl.menu_categories WHERE archived_at IS NULL AND is_active ORDER BY sort, name, id`
      : `SELECT DISTINCT btrim(category) AS name FROM cl.inventory_items
          WHERE archived_at IS NULL AND is_active AND btrim(category) <> '' ORDER BY 1`,
  );
  return rows.map((r) => r.name);
}

// ---------------------------------------------------------------- the file on disk

async function folderOf(db: Queryable, file: MonthFile): Promise<string> {
  return readSetting(db, file.folder, z.string());
}

async function pathOf(db: Queryable, file: MonthFile): Promise<string> {
  const folder = await folderOf(db, file);
  if (folder === '')
    throw new AppError(
      'VALIDATION_FAILED',
      `Choose a folder for the ${file.kind} files first (Settings → Reports).`,
    );
  return path.join(folder, file.fileName);
}

const codeOf = (error: unknown): string =>
  error instanceof Error && 'code' in error ? String(error.code) : '';

/** The file's bytes; null when there is no such file yet. */
async function readBook(target: string): Promise<Buffer | null> {
  try {
    if ((await stat(target)).size > MAX_FILE)
      throw new AppError('VALIDATION_FAILED', `${path.basename(target)} is too large to open`);
    return await readFile(target);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return null;
    if (error instanceof AppError) throw error;
    throw new AppError(
      'VALIDATION_FAILED',
      `${path.basename(target)} cannot be opened. Close it in Excel on the shop PC and try again.`,
    );
  }
}

function openBook(bytes: Buffer, name: string): Book {
  try {
    return Book.open(bytes);
  } catch {
    throw new AppError(
      'VALIDATION_FAILED',
      `${name} is not a normal Excel file or is damaged, so it was not changed. Rename it and try again to start a new one.`,
    );
  }
}

/** Written beside the file and then put in its place, so a power cut never leaves half a file. */
async function replaceFile(target: string, bytes: Buffer): Promise<void> {
  const temporary = path.join(path.dirname(target), `.coffee-lounge-${randomUUID()}.tmp`);
  try {
    const handle = await open(temporary, 'wx');
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    const code = codeOf(error);
    throw new AppError(
      'VALIDATION_FAILED',
      code === 'ENOENT'
        ? `The folder ${path.dirname(target)} is not there. Is its drive connected?`
        : code === 'ENOSPC'
          ? 'The drive is full, so the file was not saved.'
          : `${path.basename(target)} could not be saved. If it is open in Excel on the shop PC, close it and try again.`,
    );
  }
}

/** The shop's own file as it was, once, before the app writes in it for the first time. */
async function keepOriginal(target: string): Promise<void> {
  const { dir, name, ext } = path.parse(target);
  try {
    await copyFile(
      target,
      path.join(dir, `${name} (before Coffee Lounge)${ext}`),
      constants.COPYFILE_EXCL,
    );
  } catch (error) {
    if (codeOf(error) === 'EEXIST') return;
    throw new AppError(
      'VALIDATION_FAILED',
      `A safety copy of ${name}${ext} could not be made, so it was not changed.`,
    );
  }
}

// ---------------------------------------------------------------- the button

interface StoredDay {
  date: string;
  amounts: DayAmounts;
  is_final: boolean;
}

export interface MonthFileUpdate {
  file: string;
  path: string;
  sheet: string;
  date: string;
  /** Every day written, today's included. */
  written: string[];
  /** Finished days left alone because someone had filled them in by hand. */
  kept: string[];
}

export async function updateMonthFile(
  pool: pg.Pool,
  who: AuditContext,
  file: MonthFile,
  today: string,
): Promise<MonthFileUpdate> {
  return withTransaction(pool, async (tx) => {
    // One at a time: two presses must not each write over the other's file.
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`month_file:${file.key}`]);
    const target = await pathOf(tx, file);

    const { rows: stored } = await tx.query<StoredDay>(
      `SELECT business_date::text AS date, amounts, is_final FROM cl.report_month_days
        WHERE file = $1 ORDER BY business_date`,
      [file.key],
    );
    const known = new Map(stored.map((s) => [s.date, s]));
    const last = stored.at(-1)?.date;
    const unfinished = stored.find((s) => !s.is_final)?.date;
    let from = unfinished ?? (last ? addDays(last, 1) : monthOf(today).from);
    if (from > today) from = today;

    const fresh = await amountsOf(tx, file, from, today);
    // A purchase of an earlier day that was reversed after its row was written.
    const { rows: reversed } = await tx.query<{ date: string }>(
      `SELECT DISTINCT d.business_date::text AS date
         FROM cl.report_month_days d JOIN cl.purchase_receipts r ON r.business_date = d.business_date
        WHERE d.file = $1 AND d.business_date < $2::date AND r.status = 'reversed'
          AND r.reversed_at >= d.written_at - interval '1 minute'`,
      [file.key, from],
    );
    for (const { date } of reversed) {
      const day = (await amountsOf(tx, file, date, date)).get(date);
      if (day) fresh.set(date, day);
    }

    const bytes = await readBook(target);
    const book = bytes ? openBook(bytes, file.fileName) : Book.create();
    if (bytes && stored.length === 0) await keepOriginal(target);

    const days: DayToWrite[] = [...fresh].map(([date, now]) => ({
      date,
      now,
      before: known.get(date)?.amounts ?? null,
      keepHandwritten: date !== today,
    }));
    // Days written before that this file does not have: the file is new, or an older copy.
    const months = new Set([...fresh.keys()].map((d) => d.slice(0, 7)));
    for (const s of stored) {
      if (!fresh.has(s.date) && (!bytes || months.has(s.date.slice(0, 7))))
        days.push({ date: s.date, now: s.amounts, before: s.amounts, onlyIfEmpty: true });
    }

    const byMonth = Map.groupBy(
      days.sort((a, b) => a.date.localeCompare(b.date)),
      (d) => d.date.slice(0, 7),
    );
    const startWith = await firstColumns(tx, file);
    const kept: string[] = [];
    let sheet = '';
    for (const [month, list] of byMonth) {
      const done = writeDays(book, file, month, list, startWith);
      kept.push(...done.kept);
      sheet = done.sheet.name.trim();
    }

    const written = [...fresh.keys()].filter((d) => !kept.includes(d)).sort();
    await tx.query(
      `INSERT INTO cl.report_month_days (file, business_date, amounts, is_final)
       SELECT $1, x.date, x.amounts, x.date < $3::date
         FROM jsonb_to_recordset($2::jsonb) AS x(date date, amounts jsonb)
       ON CONFLICT (file, business_date) DO UPDATE
         SET amounts = EXCLUDED.amounts, is_final = EXCLUDED.is_final, written_at = now()`,
      [
        file.key,
        JSON.stringify(written.map((date) => ({ date, amounts: fresh.get(date) }))),
        today,
      ],
    );
    await writeAudit(tx, who, {
      action: 'report.month_file_update',
      entityType: 'report',
      after: { report: file.key, path: target, sheet, days: written, keptByHand: kept },
    });
    // Last, so nothing is kept in the database for a file that could not be saved.
    await replaceFile(target, book.save());
    return { file: file.key, path: target, sheet, date: today, written, kept };
  });
}

// ---------------------------------------------------------------- reading them

export async function listMonthFiles(db: Queryable, can: (permission: string) => boolean) {
  const { rows } = await db.query<{ file: string; at: Date; date: string }>(
    `SELECT file, max(written_at) AS at, max(business_date)::text AS date
       FROM cl.report_month_days GROUP BY file`,
  );
  const items = [];
  for (const f of MONTH_FILES) {
    if (!can(f.permission)) continue;
    const folder = await folderOf(db, f);
    const last = rows.find((r) => r.file === f.key);
    items.push({
      key: f.key,
      label: f.label,
      kind: f.kind,
      fileName: f.fileName,
      folder: folder === '' ? null : folder,
      lastDate: last?.date ?? null,
      updatedAt: last?.at.toISOString() ?? null,
    });
  }
  return items;
}

/** The file as it is in the folder. */
export async function monthFileBytes(db: Queryable, file: MonthFile): Promise<Buffer> {
  const bytes = await readBook(await pathOf(db, file));
  if (!bytes)
    throw new AppError('NOT_FOUND', `${file.fileName} is not there yet. Update it first.`);
  return bytes;
}

/** One month as the file has it (the latest one unless said), for the PDF. */
export async function monthFileTable(
  db: Queryable,
  file: MonthFile,
  wanted?: string,
): Promise<MonthTable & { month: string }> {
  const book = openBook(await monthFileBytes(db, file), file.fileName);
  const month =
    wanted ??
    book
      .sheets()
      .flatMap((s) => monthOfSheet(s.name) ?? [])
      .sort()
      .at(-1);
  const table = month ? readMonth(book, file, month) : null;
  if (!month || !table)
    throw new AppError('NOT_FOUND', `${file.fileName} has no sheet for ${wanted ?? 'any month'}`);
  return { ...table, month };
}
