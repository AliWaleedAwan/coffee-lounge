/**
 * The folders of the month files (`reports.sale_folder`, `reports.purchase_folder`). They are
 * folders of the shop PC, where the server runs, not of the device the owner holds; the server
 * writes there as its own Windows service, which may not write everywhere. So a folder is
 * tried when it is chosen, and refused with a plain reason rather than failing later.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { AppError } from '../../platform/errors.ts';

const windows = process.platform === 'win32';

/** Why a folder cannot be used; null when its name is fine. */
export function folderProblem(folder: string, onWindows = windows): string | null {
  const p = onWindows ? path.win32 : path.posix;
  // Never a network address: Windows would send this PC's credentials there.
  if (onWindows && !/^[a-z]:[\\/]/i.test(folder))
    return 'give a full folder on the shop PC, such as D:\\Coffee Lounge Reports';
  if (!p.isAbsolute(folder)) return 'give a full folder, starting from the top';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f<>"|?*]/.test(folder) || folder.slice(2).includes(':'))
    return 'that is not a folder name';
  const first = p.normalize(folder).split(/[\\/]/)[1]?.toLowerCase() ?? '';
  if (
    onWindows &&
    ['windows', 'program files', 'program files (x86)', 'programdata'].includes(first)
  )
    return 'choose a folder outside Windows and the programs';
  return null;
}

export const REPORT_FOLDER = z
  .string()
  .trim()
  .max(200)
  .superRefine((v, ctx) => {
    const problem = v === '' ? null : folderProblem(v);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  })
  .transform((v) => (v === '' ? '' : path.normalize(v)));

/** Makes the folder if it is not there, and tries to write in it. */
export async function tryFolder(folder: string): Promise<void> {
  if (folder === '') return;
  const probe = path.join(folder, `.coffee-lounge-${randomUUID()}.tmp`);
  try {
    await mkdir(folder, { recursive: true });
    await writeFile(probe, '');
  } catch {
    throw new AppError(
      'VALIDATION_FAILED',
      `Coffee Lounge cannot write in ${folder}. Desktop, Documents and Downloads are private to one Windows user: choose a folder of its own on a drive, such as D:\\Coffee Lounge Reports.`,
    );
  } finally {
    await rm(probe, { force: true }).catch(() => undefined);
  }
}
