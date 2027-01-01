/**
 * Where an order is served: indoors, outdoors, the lounge (owner's request, Dec 2026). The names
 * are kept in Settings (floor.locations). A table has its place (dining_tables.area), so a scanned
 * QR code or an opened table brings it along; a visit may name another one.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { writeAudit } from '../../platform/audit.ts';
import type { Queryable } from '../../platform/db/pool.ts';
import type { Tx } from '../../platform/db/tx.ts';
import { AppError } from '../../platform/errors.ts';
import { readSetting } from '../../platform/settings.ts';
import { sessionChanged, type SessionRow } from './sessions.ts';
import type { Who } from './tables.ts';

export const locationName = z.string().trim().min(1).max(60);

export function locationChoices(db: Queryable): Promise<string[]> {
  return readSetting(db, 'floor.locations', z.array(z.string()));
}

/** Names where this visit is served. The caller holds the session lock. */
export async function setSessionLocation(
  tx: Tx,
  by: Who | { kind: 'guest' },
  session: SessionRow,
  location: string,
): Promise<void> {
  const { rows } = await tx.query<{ now: string | null; area: string | null }>(
    `SELECT COALESCE(s.location, t.area) AS now, t.area
       FROM cl.dining_sessions s LEFT JOIN cl.dining_tables t ON t.id = s.table_id WHERE s.id = $1`,
    [session.id],
  );
  const before = rows[0]?.now ?? null;
  if (before === location) return;
  if (location !== rows[0]?.area && !(await locationChoices(tx)).includes(location)) {
    throw new AppError('VALIDATION_FAILED', 'Choose one of the shop’s locations');
  }
  await tx.query('UPDATE cl.dining_sessions SET location = $2 WHERE id = $1', [
    session.id,
    location,
  ]);
  await writeAudit(
    tx,
    'actor' in by ? by : { actor: { kind: 'guest' }, correlationId: randomUUID() },
    {
      action: 'session.location',
      entityType: 'dining_session',
      entityId: session.id,
      before: { location: before },
      after: { location },
    },
  );
  await sessionChanged(tx, session);
}
