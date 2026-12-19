/**
 * The bell in the top bar: unread count, the latest notices, the messages closed on screen
 * (until the next login), and sound on or off. A click anywhere else closes it (Dec 2026).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useDismissedList } from '../connection/Dismiss.tsx';
import { Link } from 'react-router';
import { clockFormat } from '../branding/clock.ts';
import { notices, playSound, setSoundOn, soundOn } from './notifications.ts';

const time = clockFormat({ hour: '2-digit', minute: '2-digit' });

export function Bell() {
  const list = useSyncExternalStore(notices.subscribe, notices.snapshot);
  const [open, setOpen] = useState(false);
  const [sound, setSound] = useState(soundOn);
  const closed = useDismissedList();
  const unread = list.filter((n) => !n.read).length;
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return (
    <span className="bell" ref={box}>
      <button
        type="button"
        className="btn btn-ghost bell-button"
        aria-expanded={open}
        aria-label={unread ? `Notifications, ${String(unread)} new` : 'Notifications'}
        onClick={() => {
          setOpen(!open);
          if (!open) notices.markAllRead();
        }}
      >
        <span aria-hidden="true">🔔</span>
        {unread ? <span className="bell-count">{unread > 9 ? '9+' : unread}</span> : null}
      </button>
      {open ? (
        <div className="bell-panel card stack" role="dialog" aria-label="Notifications">
          <div className="row">
            <strong>Notifications</strong>
            <span className="topbar-spacer" />
            <label className="row">
              <input
                type="checkbox"
                checked={sound}
                onChange={(e) => {
                  setSoundOn(e.target.checked);
                  setSound(e.target.checked);
                  if (e.target.checked) playSound('order');
                }}
              />
              Sound
            </label>
          </div>
          {list.length === 0 && closed.length === 0 ? <p className="muted">Nothing new.</p> : null}
          <ul className="stack stack-tight" role="list">
            {list.map((n) => (
              <li key={n.id} className={`bell-item bell-${n.kind}`}>
                {n.link ? (
                  <Link
                    to={n.link}
                    onClick={() => {
                      setOpen(false);
                    }}
                  >
                    {n.text}
                  </Link>
                ) : (
                  n.text
                )}
                <span className="muted"> · {time.format(n.at)}</span>
              </li>
            ))}
          </ul>
          {closed.length > 0 ? (
            <>
              <strong className="muted">Closed messages (back at the next login)</strong>
              <ul className="stack stack-tight" role="list">
                {[...closed].reverse().map((d) => (
                  <li key={d.key} className="bell-item bell-alert">
                    {d.link ? (
                      <Link
                        to={d.link}
                        onClick={() => {
                          setOpen(false);
                        }}
                      >
                        {d.text}
                      </Link>
                    ) : (
                      d.text
                    )}
                    <span className="muted"> · {time.format(d.at)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {list.length > 0 ? (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                notices.clear();
              }}
            >
              Clear
            </button>
          ) : null}
        </div>
      ) : null}
    </span>
  );
}
