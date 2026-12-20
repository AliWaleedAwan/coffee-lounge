/**
 * The signed-in frame: top bar (shop, user, Switch user, Log out), connection banner,
 * navigation built from permissions, and the live-update stream.
 */
import { clearDismissed } from '../connection/Dismiss.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from '../live/Bell.tsx';
import { createContext, use, useEffect, useRef, useState, type ReactNode } from 'react';
import { Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { api, ApiError } from '../api/client.ts';
import { permissionSet, signInPath, roleLabel, useMe, type Me } from '../auth/session.ts';
import { savedBranding, useBranding } from '../branding/brand.ts';
import { BackupBanner } from '../connection/BackupBanner.tsx';
import { ConnectionBanner } from '../connection/ConnectionBanner.tsx';
import { LiveUpdates } from '../live/LiveUpdates.tsx';
import { PrinterBanner } from './printing/PrinterBanner.tsx';
import { visibleAreas, type Area } from '../nav/areas.ts';
import { useTableSearch } from '../components/TableSearch.tsx';

const MeContext = createContext<Me | null>(null);

/** The signed-in user; only valid inside the shell. */
export function useSignedIn(): Me {
  const me = use(MeContext);
  if (!me) throw new Error('useSignedIn outside the signed-in shell');
  return me;
}

function FullScreenMessage({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <main className="center-screen">
      <div className="center-card card" role="status">
        <span className="brand-mark">{savedBranding().shopName}</span>
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}

/** Loads `/auth/me` and sends the device to registration, PIN or login when needed. */
export function RequireSession() {
  const me = useMe();
  const location = useLocation();
  const error = me.error;
  if (error instanceof ApiError) {
    if (error.code === 'DEVICE_NOT_REGISTERED') return <Navigate to="/register" replace />;
    if (error.code === 'UNAUTHENTICATED') {
      return <Navigate to={signInPath()} replace state={{ from: location.pathname }} />;
    }
  }
  if (me.data) {
    if (me.data.mustChangePassword && location.pathname !== '/account') {
      return <Navigate to="/account" replace />;
    }
    return (
      <MeContext value={me.data}>
        <Shell me={me.data} />
      </MeContext>
    );
  }
  if (me.isError) {
    return (
      <FullScreenMessage title="Cannot reach the server">
        <ConnectionBanner />
        <button type="button" className="btn btn-primary btn-lg" onClick={() => void me.refetch()}>
          Try again
        </button>
      </FullScreenMessage>
    );
  }
  return <FullScreenMessage title="Loading…" />;
}

/** Demo only (a loaded demo, docs/phase-8/DEMO.md): become another role with one click. */
function DemoSwitch({ me }: { me: Me }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const demo = useQuery({
    queryKey: ['demo'],
    queryFn: ({ signal }) =>
      api<{ active: boolean; people: { username: string; name: string; role: string }[] }>(
        '/demo',
        { signal },
      ),
  });
  const swap = useMutation({
    mutationFn: (username: string) =>
      api<undefined>('/demo/switch', { method: 'POST', body: { username } }),
    onSuccess: () => {
      client.clear();
      void navigate('/', { replace: true });
    },
  });
  if (!demo.data?.active) return null;
  const known = demo.data.people.some((p) => p.username === me.user.username);
  return (
    <label className="demo-switch">
      <span className="chip chip-warning">Demo</span>
      <span className="visually-hidden">Switch to role</span>
      <select
        value={known ? me.user.username : ''}
        disabled={swap.isPending}
        onChange={(e) => {
          swap.mutate(e.target.value);
        }}
      >
        {known ? null : <option value="">{me.user.name}</option>}
        {demo.data.people.map((p) => (
          <option key={p.username} value={p.username}>
            {p.role}: {p.name}
          </option>
        ))}
      </select>
    </label>
  );
}

interface DesktopBridge {
  minimize?: () => void;
  close?: () => void;
}

/**
 * The main system: the counter app, a browser on the shop PC itself, or someone who looks after
 * the system (owner, manager). Waiter, kitchen and other phones and tablets are not.
 */
function mainSystem(looksAfterSystem: boolean): boolean {
  if (looksAfterSystem) return true;
  if ((window as unknown as { coffeeLounge?: unknown }).coffeeLounge) return true;
  return ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
}

/** Only in the counter app: large Minimize and Close buttons. */
function WindowControls() {
  const bridge = (window as unknown as { coffeeLounge?: DesktopBridge }).coffeeLounge;
  if (!bridge?.minimize || !bridge.close) return null;
  const { minimize, close } = bridge;
  return (
    <span className="window-controls">
      <button
        type="button"
        className="btn btn-secondary window-btn"
        aria-label="Minimize"
        title="Minimize"
        onClick={() => {
          minimize();
        }}
      >
        —
      </button>
      <button
        type="button"
        className="btn btn-danger window-btn"
        aria-label="Close the app"
        title="Close"
        onClick={() => {
          if (window.confirm('Close Coffee Lounge on this PC? Orders and bills are kept.')) close();
        }}
      >
        ✕
      </button>
    </span>
  );
}

function Shell({ me }: { me: Me }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const permissions = permissionSet(me);
  const areas = visibleAreas(permissions);
  const branding = useBranding();
  const logout = useMutation({
    mutationFn: () => api<undefined>('/auth/logout', { method: 'POST' }),
    onSettled: () => {
      clearDismissed();
      client.clear();
      void navigate(me.device.kind === 'waiter' ? '/pin' : '/login', { replace: true });
    },
  });

  const location = useLocation();
  // The till fills the screen; the menu waits in a drop-down, closed (Dec 2026).
  const till = location.pathname === '/pos';
  const mainRef = useRef<HTMLElement>(null);
  useTableSearch(mainRef);
  return (
    <div className={till ? 'shell shell-till' : 'shell'}>
      <header className="topbar">
        {till ? <MenuDropdown areas={areas} /> : null}
        <span className="brand-mark">{branding.shopName}</span>
        <span className="chip chip-info">{me.device.name}</span>
        <span className="topbar-spacer" />
        <DemoSwitch me={me} />
        {permissions.has('payments.collect') && !till ? (
          <NavLink className="btn btn-primary" to="/pos">
            Cashier screen
          </NavLink>
        ) : null}
        <Bell />
        <span className="topbar-user">
          {me.user.name} · {roleLabel(me)}
        </span>
        <NavLink className="btn btn-ghost" to="/account">
          My account
        </NavLink>
        <NavLink className="btn btn-secondary" to="/pin">
          Switch user
        </NavLink>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={logout.isPending}
          onClick={() => {
            logout.mutate();
          }}
        >
          Log out
        </button>
        <WindowControls />
      </header>
      <div className="status-banners">
        <ConnectionBanner />
        {/* Backup and printer problems show on the main system only, never on a waiter's phone. */}
        {mainSystem(permissions.has('system.health')) ? (
          <>
            <BackupBanner canSeeHealth={permissions.has('system.health')} />
            <PrinterBanner
              canSee={permissions.has('kitchen.read')}
              canFix={permissions.has('kitchen.reprint')}
              canSetUp={permissions.has('printers.manage')}
            />
          </>
        ) : null}
      </div>
      <div className="shell-body">
        {till ? null : (
          <nav className="nav" aria-label="Main">
            {areas.map((area) => (
              <NavLink key={area.id} to={area.path}>
                {area.label}
              </NavLink>
            ))}
          </nav>
        )}
        <main className="main" id="main" ref={mainRef}>
          <Outlet />
        </main>
      </div>
      <LiveUpdates />
    </div>
  );
}

/** On the till: the menu in a drop-down, closed until opened; a click elsewhere closes it. */
function MenuDropdown({ areas }: { areas: Area[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => {
      document.removeEventListener('pointerdown', away);
    };
  }, [open]);
  return (
    <div className="menu-dropdown" ref={box}>
      <button
        type="button"
        className="btn btn-secondary"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        ☰ Menu
      </button>
      {open ? (
        <nav className="menu-dropdown-list card" aria-label="Main">
          {areas.map((area) => (
            <NavLink
              key={area.id}
              to={area.path}
              onClick={() => {
                setOpen(false);
              }}
            >
              {area.label}
            </NavLink>
          ))}
        </nav>
      ) : null}
    </div>
  );
}

/** Shown for areas built in later phases, and for areas the user cannot open. */
export function AreaPage({ area, children }: { area: Area; children?: ReactNode }) {
  const me = useSignedIn();
  const allowed = area.anyOf.some((p) => permissionSet(me).has(p));
  if (!allowed) {
    return (
      <>
        <h1>{area.label}</h1>
        <div role="alert" className="banner banner-danger">
          Your role does not include this area. Ask a manager if you need it.
        </div>
      </>
    );
  }
  if (children) return <>{children}</>;
  return (
    <>
      <h1>{area.label}</h1>
      <div className="card stack">
        <p>This area is not built yet. It arrives in a later phase of the build.</p>
        <p className="muted">
          You can see it because your role includes {area.anyOf.join(' or ')}.
        </p>
      </div>
    </>
  );
}
