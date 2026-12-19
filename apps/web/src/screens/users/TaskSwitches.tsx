/** The dozen tasks as on/off switches, for a role or for one person. */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, messageOf } from '../../api/client.ts';
import { useWritesAllowed } from '../../connection/ConnectionBanner.tsx';
import { taskChanges, TASKS, taskState, type AccessChange } from './tasks.ts';

export function TaskSwitches({
  label,
  has,
  toChanges,
  readOnly = false,
}: {
  label: string;
  has: ReadonlySet<string>;
  toChanges: (key: string, on: boolean) => AccessChange[];
  readOnly?: boolean;
}) {
  const writes = useWritesAllowed();
  const client = useQueryClient();
  const change = useMutation({
    mutationFn: async (input: { id: string; changes: AccessChange[] }) => {
      for (const c of input.changes) {
        await api(c.path, {
          method: c.method,
          ...(c.body !== undefined ? { body: c.body } : {}),
        });
      }
    },
    onSettled: () => client.invalidateQueries({ queryKey: ['access'] }),
  });
  return (
    <div className="stack" role="group" aria-label={label}>
      {change.isError ? (
        <div role="alert" className="banner banner-danger">
          {messageOf(change.error)}
        </div>
      ) : null}
      <div className="task-grid">
        {TASKS.map((t) => {
          const state = taskState(t, has);
          const saving = change.isPending && change.variables.id === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="switch"
              aria-checked={state === 'on'}
              className={`task-switch task-${state}`}
              disabled={readOnly || !writes || change.isPending}
              onClick={() => {
                const on = state !== 'on';
                change.mutate({
                  id: t.id,
                  changes: taskChanges(t, on, has).flatMap((key) => toChanges(key, on)),
                });
              }}
            >
              <span>
                <strong>{t.label}</strong>
                <span className="muted task-hint">{t.hint}</span>
              </span>
              <span className="task-state">
                {saving ? '…' : state === 'on' ? 'Yes' : state === 'some' ? 'Partly' : 'No'}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
