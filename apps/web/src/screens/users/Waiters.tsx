/**
 * Waiters, the short way (owner's request, Dec 2026): a name is enough to add one, and a PIN is
 * the manager's choice. On a waiter phone they tap their name, and type the PIN if they have one.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, messageOf } from '../../api/client.ts';
import { Field } from '../../components/Field.tsx';
import { useWritesAllowed } from '../../connection/ConnectionBanner.tsx';

interface Waiter {
  id: string;
  username: string;
  displayName: string;
  hasPin: boolean;
}

const digits = (v: string) => v.replace(/\D/g, '').slice(0, 4);

/** "Ali Raza" → "ali.raza", with a number when that one is taken. */
export function usernameFor(name: string, taken: ReadonlySet<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '.')
      .replace(/^\.+|\.+$/g, '')
      .slice(0, 30) || 'waiter';
  const start = base.length < 2 ? `waiter.${base}` : base;
  let candidate = start;
  for (let n = 2; taken.has(candidate); n++) candidate = `${start}${String(n)}`;
  return candidate;
}

export function Waiters({ waiters, taken }: { waiters: Waiter[]; taken: ReadonlySet<string> }) {
  const writes = useWritesAllowed();
  const client = useQueryClient();
  const [name, setName] = useState('');
  const [newPin, setNewPin] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const save = useMutation({
    mutationFn: (c: { path: string; method: 'POST' | 'PUT'; body: unknown; done: string }) =>
      api(c.path, { method: c.method, body: c.body }),
    onSuccess: () => {
      setEditing(null);
      setPin('');
    },
    onSettled: () => client.invalidateQueries({ queryKey: ['access'] }),
  });
  const busy = !writes || save.isPending;
  return (
    <section className="card stack" aria-labelledby="waiters-head">
      <h2 id="waiters-head">Waiters</h2>
      <p className="muted">
        On a waiter phone they tap their name to start. Give a PIN to anyone who should type one.
      </p>
      {save.isSuccess ? (
        <div role="status" className="banner banner-success">
          {save.variables.done}
        </div>
      ) : null}
      {save.isError ? (
        <div role="alert" className="banner banner-danger">
          {messageOf(save.error)}
        </div>
      ) : null}
      <ul className="stack stack-tight" role="list" aria-label="Waiters">
        {waiters.map((w) => (
          <li key={w.id} className="row waiter-row">
            <strong>{w.displayName}</strong>
            <span className={w.hasPin ? 'chip chip-ok' : 'chip'}>
              {w.hasPin ? 'PIN on' : 'No PIN'}
            </span>
            <span className="topbar-spacer" />
            {editing === w.id ? (
              <form
                className="row"
                aria-label={`PIN for ${w.displayName}`}
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  if (pin.length !== 4 || busy) return;
                  save.mutate({
                    path: `/users/${w.id}/pin`,
                    method: 'PUT',
                    body: { pin },
                    done: `PIN saved for ${w.displayName}.`,
                  });
                }}
              >
                <Field
                  label="4-digit PIN"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  value={pin}
                  onChange={(e) => {
                    setPin(digits(e.target.value));
                  }}
                />
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy || pin.length !== 4}
                >
                  Save PIN
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => {
                    setEditing(null);
                  }}
                >
                  Cancel
                </button>
              </form>
            ) : (
              <>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => {
                    setEditing(w.id);
                    setPin('');
                  }}
                >
                  {w.hasPin ? 'Change PIN' : 'Set PIN'}
                  <span className="visually-hidden"> for {w.displayName}</span>
                </button>
                {w.hasPin ? (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={busy}
                    onClick={() => {
                      save.mutate({
                        path: `/users/${w.id}/pin`,
                        method: 'PUT',
                        body: { pin: null },
                        done: `${w.displayName} no longer needs a PIN.`,
                      });
                    }}
                  >
                    Remove PIN<span className="visually-hidden"> of {w.displayName}</span>
                  </button>
                ) : null}
              </>
            )}
          </li>
        ))}
      </ul>
      <form
        className="row"
        aria-label="Add a waiter"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const shown = name.trim();
          if (!shown || busy || (newPin !== '' && newPin.length !== 4)) return;
          save.mutate(
            {
              path: '/users',
              method: 'POST',
              body: {
                username: usernameFor(shown, taken),
                displayName: shown,
                // Nobody types it: a waiter comes in by name. A manager can set one later.
                password: crypto.randomUUID(),
                ...(newPin ? { pin: newPin } : {}),
                roles: ['waiter'],
              },
              done: `${shown} is added and shows on the waiter phones.`,
            },
            {
              onSuccess: () => {
                setName('');
                setNewPin('');
              },
            },
          );
        }}
      >
        <Field
          label="New waiter's name"
          maxLength={60}
          autoComplete="off"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
        <Field
          label="PIN, 4 digits (optional)"
          type="password"
          inputMode="numeric"
          autoComplete="off"
          value={newPin}
          onChange={(e) => {
            setNewPin(digits(e.target.value));
          }}
        />
        <button
          type="submit"
          className="btn btn-primary"
          disabled={busy || !name.trim() || (newPin !== '' && newPin.length !== 4)}
        >
          Add waiter
        </button>
      </form>
    </section>
  );
}
