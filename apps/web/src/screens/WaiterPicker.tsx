/**
 * Who is taking orders? (owner's request, Dec 2026): on a waiter phone or tablet nobody types a
 * username or a password. The waiter taps their name, and types their PIN only if a manager gave
 * them one (Users & roles, Waiters).
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { api, ApiError, messageOf } from '../api/client.ts';
import { startSession, type Me } from '../auth/session.ts';
import { savedBranding } from '../branding/brand.ts';
import { PinPad } from '../components/PinPad.tsx';
import { clearDismissed } from '../connection/Dismiss.tsx';

export interface WaiterChoice {
  username: string;
  name: string;
  /** open: one tap; pin: types it; ask: a manager must give them a PIN first. */
  entry: 'open' | 'pin' | 'ask';
}

export function WaiterPicker({
  waiters,
  onOther,
}: {
  waiters: WaiterChoice[];
  /** Someone who is not a waiter comes in with their username and PIN. */
  onOther: () => void;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const client = useQueryClient();
  const [chosen, setChosen] = useState<WaiterChoice | null>(null);
  const [attempt, setAttempt] = useState(0);
  const login = useMutation({
    mutationFn: (input: { username: string; pin?: string }) =>
      api<Me>('/auth/waiter-login', { method: 'POST', body: input }),
    onSuccess: (me) => {
      clearDismissed();
      startSession(client, me);
      void navigate('/', { replace: true });
    },
    onError: (error) => {
      setAttempt((n) => n + 1);
      if (error instanceof ApiError && error.code === 'DEVICE_NOT_REGISTERED') {
        void navigate('/register', { replace: true });
      }
    },
  });
  return (
    <main className="center-screen">
      <div className="center-card card">
        <span className="brand-mark">{savedBranding().shopName}</span>
        <h1>Who is taking orders?</h1>
        <p className="muted">Tap your name.</p>
        <div className="user-tiles" role="group" aria-label="Waiters">
          {waiters.map((w) => (
            <button
              key={w.username}
              type="button"
              className="btn btn-secondary btn-lg user-tile"
              aria-pressed={chosen?.username === w.username}
              disabled={login.isPending}
              onClick={() => {
                login.reset();
                setChosen(w);
                if (w.entry === 'open') login.mutate({ username: w.username });
              }}
            >
              {w.name}
            </button>
          ))}
        </div>
        {login.isError ? (
          <div role="alert" className="banner banner-danger">
            {chosen?.entry === 'pin' &&
            login.error instanceof ApiError &&
            login.error.code === 'UNAUTHENTICATED'
              ? 'That PIN is not right. Try again.'
              : messageOf(login.error)}
          </div>
        ) : null}
        {chosen?.entry === 'ask' ? (
          <div role="status" className="banner banner-warning">
            {chosen.name} has extra permissions: ask a manager to set a PIN first.
          </div>
        ) : null}
        {chosen?.entry === 'pin' ? (
          <PinPad
            label={`PIN for ${chosen.name}`}
            disabled={login.isPending}
            submitLabel={login.isPending ? '…' : 'Enter'}
            resetKey={`${chosen.username}:${String(attempt)}`}
            onSubmit={(pin) => {
              login.mutate({ username: chosen.username, pin });
            }}
          />
        ) : null}
        <button type="button" className="btn btn-ghost" onClick={onOther}>
          Not a waiter? Use a PIN
        </button>
        <Link to="/login" state={location.state as unknown}>
          Log in with a password instead
        </Link>
      </div>
    </main>
  );
}
