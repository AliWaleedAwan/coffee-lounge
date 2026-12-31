/**
 * The day-wise sale and purchase files (owner's request, Dec 2026): Excel files kept in a
 * folder of the shop PC, one sheet a month and one row a day. "Update today" writes today's
 * row, again and again if pressed again; the file can also be downloaded to this device. Who
 * may change settings chooses the folders here.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { API_BASE, api, messageOf } from '../../api/client.ts';
import { permissionSet, useMe } from '../../auth/session.ts';
import { useWritesAllowed } from '../../connection/ConnectionBanner.tsx';
import { Loading } from '../../components/Loading.tsx';
import { SettingRow, useSettings } from '../settings/OwnerSettings.tsx';

interface MonthFile {
  key: string;
  label: string;
  kind: 'sale' | 'purchase';
  fileName: string;
  folder: string | null;
  lastDate: string | null;
  updatedAt: string | null;
}
interface Updated {
  path: string;
  sheet: string;
  date: string;
  written: string[];
  kept: string[];
}

const dayText = (iso: string) => iso.split('-').reverse().join('/');

export function MonthFilesPanel() {
  const me = useMe();
  const maySet = me.data ? permissionSet(me.data).has('settings.manage') : false;
  const files = useQuery({
    queryKey: ['reports', 'month-files'],
    queryFn: ({ signal }) => api<{ items: MonthFile[] }>('/reports/month-files', { signal }),
    meta: { topics: ['cashier', 'inventory'] },
  });
  if (files.isPending) return <Loading label="Loading the files" />;
  if (files.isError)
    return (
      <div role="alert" className="banner banner-danger">
        {messageOf(files.error)}
      </div>
    );
  const items = files.data.items;
  return (
    <>
      <p className="muted">
        One sheet for each month and one row for each day. Press Update today at any time: it adds
        today&rsquo;s row, or brings it up to date.
      </p>
      {items.length === 0 ? (
        <p className="banner banner-warning">
          These files show purchase costs. Ask the owner for permission to see costs.
        </p>
      ) : null}
      {items.map((f) => (
        <FileCard key={f.key} file={f} />
      ))}
      {maySet ? <Folders /> : null}
    </>
  );
}

function FileCard({ file }: { file: MonthFile }) {
  const writes = useWritesAllowed();
  const client = useQueryClient();
  const update = useMutation({
    mutationFn: () => api<Updated>(`/reports/month-files/${file.key}`, { method: 'POST' }),
    onSettled: () => client.invalidateQueries({ queryKey: ['reports', 'month-files'] }),
  });
  const done = update.data;
  const others = done ? done.written.filter((d) => d !== done.date) : [];
  const head = `month-file-${file.key}`;
  return (
    <section className="card stack" aria-labelledby={head}>
      <h2 id={head}>{file.label}</h2>
      <p className="muted">
        {file.folder === null
          ? 'No folder chosen yet.'
          : `${file.fileName} in ${file.folder} on the shop PC`}
        {file.lastDate ? ` · last day written ${dayText(file.lastDate)}` : ''}
      </p>
      <div className="row" role="group" aria-label={file.label}>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!writes || file.folder === null || update.isPending}
          onClick={() => {
            update.mutate();
          }}
        >
          {update.isPending ? 'Updating…' : 'Update today'}
        </button>
        {file.folder !== null && file.lastDate !== null
          ? (['xlsx', 'pdf'] as const).map((f) => (
              <a
                key={f}
                className="btn btn-ghost"
                href={`${API_BASE}/reports/month-files/${file.key}/file?format=${f}`}
                download
              >
                Download {f === 'xlsx' ? 'Excel' : 'PDF'}
              </a>
            ))
          : null}
      </div>
      {done ? (
        <p role="status" className="banner banner-success">
          {dayText(done.date)} is written in the sheet {done.sheet}.
          {others.length > 0 ? ` Also brought up to date: ${others.map(dayText).join(', ')}.` : ''}
          {done.kept.length > 0
            ? ` Left as filled in by hand: ${done.kept.map(dayText).join(', ')}.`
            : ''}
        </p>
      ) : null}
      {update.isError ? (
        <div role="alert" className="banner banner-danger">
          {messageOf(update.error)}
        </div>
      ) : null}
    </section>
  );
}

/** The two folders, saved like any other setting. */
function Folders() {
  const settings = useSettings();
  const client = useQueryClient();
  const saved = settings.dataUpdatedAt;
  useEffect(() => {
    void client.invalidateQueries({ queryKey: ['reports', 'month-files'] });
  }, [client, saved]);
  const folders = (settings.data?.items ?? []).filter((s) => s.group === 'Reports');
  if (settings.isError)
    return (
      <div role="alert" className="banner banner-danger">
        {messageOf(settings.error)}
      </div>
    );
  return (
    <section className="card stack" aria-labelledby="month-folders">
      <h2 id="month-folders">Where the files are kept</h2>
      {folders.map((s) => (
        <SettingRow key={s.key} setting={s} />
      ))}
    </section>
  );
}
