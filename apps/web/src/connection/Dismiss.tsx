/**
 * A banner the reader can close once seen (owner's request, Dec 2026). It stays closed until the
 * next login on this device, and only for the same problem: a new or changed problem shows
 * again. What was closed is kept in the bell, so it can still be read there.
 */
import { useSyncExternalStore } from 'react';

const STORE = 'cl.dismissed-banners';

export interface Dismissed {
  key: string;
  text: string;
  link: string | null;
  at: number;
}

function load(): Dismissed[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) ?? '[]') as unknown;
    return Array.isArray(raw)
      ? (raw as Dismissed[]).filter((d) => typeof d === 'object' && typeof d.key === 'string')
      : [];
  } catch {
    return [];
  }
}

let list: Dismissed[] = load();
const listeners = new Set<() => void>();

function save(next: Dismissed[]): void {
  list = next;
  try {
    localStorage.setItem(STORE, JSON.stringify(next));
  } catch {
    // closed for now; it may show again after a reload
  }
  for (const l of listeners) l();
}

export const dismissedStore = {
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  snapshot: (): Dismissed[] => list,
};

/** Called at every login, PIN switch and logout: closed messages show again. */
export function clearDismissed(): void {
  save([]);
}

export function useDismissed(): [
  (key: string) => boolean,
  (key: string, text: string, link?: string | null) => void,
] {
  const current = useSyncExternalStore(dismissedStore.subscribe, dismissedStore.snapshot);
  const dismiss = (key: string, text: string, link: string | null = null) => {
    save([...list.filter((d) => d.key !== key), { key, text, link, at: Date.now() }].slice(-50));
  };
  return [(key) => current.some((d) => d.key === key), dismiss];
}

export function useDismissedList(): Dismissed[] {
  return useSyncExternalStore(dismissedStore.subscribe, dismissedStore.snapshot);
}

export function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button
      type="button"
      className="banner-close"
      aria-label="Close this message (it stays in the bell)"
      onClick={onClose}
    >
      ✕
    </button>
  );
}
