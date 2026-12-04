/**
 * A banner the reader can close once seen (owner's request, Dec 2026). Closed for this
 * session only, and only for the same problem: a new or changed problem shows again.
 */
import { useState } from 'react';

const STORE = 'cl.dismissed-banners';

function load(): string[] {
  try {
    return JSON.parse(sessionStorage.getItem(STORE) ?? '[]') as string[];
  } catch {
    return [];
  }
}

export function useDismissed(): [(key: string) => boolean, (key: string) => void] {
  const [keys, setKeys] = useState<string[]>(load);
  const dismiss = (key: string) => {
    const next = [...keys.filter((k) => k !== key), key].slice(-50);
    setKeys(next);
    try {
      sessionStorage.setItem(STORE, JSON.stringify(next));
    } catch {
      // closed for now; it may show again after a reload
    }
  };
  return [(key) => keys.includes(key), dismiss];
}

export function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button
      type="button"
      className="banner-close"
      aria-label="Close this message"
      onClick={onClose}
    >
      ✕
    </button>
  );
}
