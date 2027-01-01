/**
 * System health (API.md §5.8, AT-120). No automatic polling: an authenticated request
 * counts as activity and would keep the session from locking. It refreshes on focus,
 * on `system` hints, and on the Refresh button.
 */
import { useQuery } from '@tanstack/react-query';
import { api, messageOf } from '../api/client.ts';
import { UpdateCard } from './UpdateCard.tsx';
import { clockFormat } from '../branding/clock.ts';

export interface SystemHealth {
  api: 'ok' | 'degraded';
  database: 'ok' | 'unreachable';
  databaseRestarts?: { last: string | null; lastWeek: number };
  worker: { status: 'ok' | 'stale' | 'down'; lastHeartbeatAt: string | null };
  printer: { status: 'ok' | 'error' | 'unknown'; openJobs: number };
  backup: {
    lastSuccessAt: string | null;
    lastVerifiedAt: string | null;
    usbDrivePresent: boolean;
    configured?: boolean;
    driveFreeBytes?: number | null;
    lastDump?: { at: string; status: string; error: string | null } | null;
    archiver?: { enabled: boolean; lastArchivedAt: string | null; lastFailedAt: string | null };
    message?: string | null;
    lastTestRestore?: { status: string; error: string | null } | null;
    lastOffsite?: { at: string; status: string; error: string | null } | null;
  };
  disk: { freePercent: number | null; status: 'ok' | 'warning' | 'critical' | 'unknown' };
  internet: 'online' | 'offline';
  warnings: Record<string, string>;
  version: string;
  checkedAt: string;
}

type Tone = 'ok' | 'warning' | 'danger' | 'info';

interface Row {
  label: string;
  value: string;
  tone: Tone;
  note?: string;
}

const time = clockFormat({
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});
const when = (iso: string | null): string => (iso ? time.format(new Date(iso)) : 'never');

export function healthRows(h: SystemHealth): Row[] {
  return [
    {
      label: 'Server',
      value: h.api === 'ok' ? 'Running' : 'Needs attention',
      tone: h.api === 'ok' ? 'ok' : 'warning',
      note: `Version ${h.version}`,
    },
    {
      label: 'Database',
      value: h.database === 'ok' ? 'Connected' : 'Not reachable',
      tone: h.database === 'ok' ? 'ok' : 'danger',
      ...(h.databaseRestarts?.last
        ? {
            note: `Restarted by itself ${String(h.databaseRestarts.lastWeek)} times this week; last ${when(h.databaseRestarts.last)}`,
          }
        : {}),
    },
    {
      label: 'Background worker',
      value: { ok: 'Running', stale: 'Stopped responding', down: 'Not running' }[h.worker.status],
      tone: h.worker.status === 'ok' ? 'ok' : 'danger',
      note: `Last heartbeat: ${when(h.worker.lastHeartbeatAt)}`,
    },
    {
      label: 'Disk space',
      value: h.disk.freePercent === null ? 'Unknown' : `${h.disk.freePercent.toFixed(1)} % free`,
      tone: { ok: 'ok', warning: 'warning', critical: 'danger', unknown: 'info' }[
        h.disk.status
      ] as Tone,
      ...(h.disk.status === 'warning' || h.disk.status === 'critical'
        ? { note: 'Free up space or ask the technician.' }
        : {}),
    },
    {
      label: 'Backup drive',
      value: h.backup.usbDrivePresent ? 'Plugged in' : 'Missing',
      tone: h.backup.usbDrivePresent ? 'ok' : 'warning',
      note:
        h.backup.driveFreeBytes === null || h.backup.driveFreeBytes === undefined
          ? `Last backup: ${when(h.backup.lastSuccessAt)}`
          : `Last backup: ${when(h.backup.lastSuccessAt)} · ${(h.backup.driveFreeBytes / 1e9).toFixed(0)} GB free`,
    },
    ...(h.backup.configured
      ? [
          {
            label: 'Backups',
            value: h.backup.message ? 'Problem' : 'Working',
            tone: (h.backup.message ? 'danger' : 'ok') as Tone,
            note:
              h.backup.message ??
              (h.backup.archiver?.enabled
                ? `Latest changes copied: ${when(h.backup.archiver.lastArchivedAt ?? null)}`
                : 'Continuous copying is off'),
          },
          {
            label: 'Test restore (weekly)',
            value:
              h.backup.lastTestRestore?.status === 'failed'
                ? 'Found a problem'
                : h.backup.lastVerifiedAt
                  ? 'Passed'
                  : 'Not run yet',
            tone: (h.backup.lastTestRestore?.status === 'failed'
              ? 'danger'
              : h.backup.lastVerifiedAt
                ? 'ok'
                : 'info') as Tone,
            note:
              h.backup.lastTestRestore?.error ?? `Last passed: ${when(h.backup.lastVerifiedAt)}`,
          },
          {
            label: 'Off-site copy',
            value: !h.backup.lastOffsite
              ? 'Not set up or none yet'
              : h.backup.lastOffsite.status === 'succeeded'
                ? 'Copied'
                : 'Waiting for internet',
            tone: (h.backup.lastOffsite?.status === 'succeeded' ? 'ok' : 'info') as Tone,
            note: h.backup.lastOffsite
              ? `${when(h.backup.lastOffsite.at)}${h.backup.lastOffsite.error ? ` · ${h.backup.lastOffsite.error}` : ''}`
              : 'Settings → Off-site copy',
          },
        ]
      : []),
    {
      label: 'Printer',
      value: { ok: 'Ready', error: 'Problem', unknown: 'Not set up yet' }[h.printer.status],
      tone: { ok: 'ok', error: 'danger', unknown: 'info' }[h.printer.status] as Tone,
      note: `${h.printer.openJobs} jobs waiting`,
    },
    {
      label: 'Internet',
      value: h.internet === 'online' ? 'Online' : 'Offline',
      tone: h.internet === 'online' ? 'ok' : 'info',
      note: 'The shop works without internet.',
    },
  ];
}

const CHIP: Record<Tone, string> = {
  ok: 'chip chip-ok',
  warning: 'chip chip-warning',
  danger: 'chip chip-danger',
  info: 'chip chip-info',
};

export function HealthScreen() {
  const health = useQuery({
    queryKey: ['system', 'health'],
    queryFn: ({ signal }) => api<SystemHealth>('/system/health', { signal }),
    meta: { topics: ['system'] },
  });

  return (
    <>
      <h1>System health</h1>
      <UpdateCard />
      {health.isError ? (
        <div role="alert" className="banner banner-danger">
          {messageOf(health.error)}
        </div>
      ) : null}
      {health.data ? (
        <>
          {Object.entries(health.data.warnings).map(([key, text]) => (
            <div key={key} role="alert" className="banner banner-warning">
              {text}
            </div>
          ))}
          <div className="grid-tiles">
            {healthRows(health.data).map((row) => (
              <section key={row.label} className="card stack" aria-label={row.label}>
                <h2>{row.label}</h2>
                <span className={CHIP[row.tone]}>{row.value}</span>
                {row.note ? <p className="muted">{row.note}</p> : null}
              </section>
            ))}
          </div>
          <p className="muted">Checked {when(health.data.checkedAt)}</p>
        </>
      ) : health.isPending ? (
        <p role="status">Loading…</p>
      ) : null}
      <div>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={health.isFetching}
          onClick={() => void health.refetch()}
        >
          {health.isFetching ? 'Checking…' : 'Refresh'}
        </button>
      </div>
    </>
  );
}
