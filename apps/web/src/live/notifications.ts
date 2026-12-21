/**
 * The bell (owner's request, Dec 2026): what needs someone's attention, from the live hints
 * this device already receives (the server sends each device only what its user may see),
 * with a different sound per kind. Kept in memory for this tab; nothing is stored.
 */
import type { LiveHint } from './live-client.ts';

export type NoticeKind = 'order' | 'ready' | 'urgent' | 'bill' | 'alert';

export interface Notice {
  id: string;
  kind: NoticeKind;
  text: string;
  link: string | null;
  /** The visit it is about, if any. */
  session: string | null;
  at: number;
  read: boolean;
}

const sessionOf = (topics: string[]): string | null =>
  topics.find((t) => t.startsWith('session:'))?.slice('session:'.length) ?? null;

/** The notice a hint deserves, or null: most hints only refresh screens. */
export function noticeFor(hint: LiveHint): Omit<Notice, 'id' | 'at' | 'read' | 'session'> | null {
  const session = sessionOf(hint.topics);
  switch (hint.event) {
    case 'round.submitted':
      return {
        kind: 'order',
        text: 'New guest order to accept',
        link: session ? `/sessions/${session}` : '/floor',
      };
    case 'round.placed':
      return {
        kind: 'order',
        text: 'New order from a waiter',
        link: session ? `/sessions/${session}` : '/floor',
      };
    case 'ticket.ready':
      return {
        kind: 'ready',
        text: 'An order is ready',
        link: session ? `/sessions/${session}` : '/pickup',
      };
    case 'round.escalated':
      return { kind: 'urgent', text: 'An order has waited too long', link: '/approvals' };
    case 'session.bill_requested':
      return {
        kind: 'bill',
        text: 'A table asked for the bill',
        link: session ? `/counter?session=${session}` : '/counter',
      };
    case 'alert.raised':
      return { kind: 'alert', text: 'New alert to look at', link: '/operations' };
    default:
      return null;
  }
}

/** The sender does not need to hear it: no order bell on waiter phones, no ready bell in the kitchen. */
export const quietOn = (event: string, device: string | undefined): boolean =>
  (event === 'round.placed' && device === 'waiter') ||
  (event === 'ticket.ready' && device === 'kitchen');

type Listener = () => void;

class NoticeStore {
  private list: Notice[] = [];
  private readonly listeners = new Set<Listener>();
  private readonly seen = new Set<string>();

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  snapshot = (): Notice[] => this.list;

  /** Adds the notice for a hint (once per hint), plays its sound; true if one was added. */
  add(hint: LiveHint, now = Date.now()): boolean {
    const n = noticeFor(hint);
    const key = `${hint.event}:${hint.entity?.id ?? hint.id}`;
    if (!n || this.seen.has(key)) return false;
    this.seen.add(key);
    this.list = [
      { ...n, session: sessionOf(hint.topics), id: hint.id || key, at: now, read: false },
      ...this.list,
    ].slice(0, 30);
    playSound(n.kind);
    this.emit();
    return true;
  }

  markRead(id: string): void {
    this.list = this.list.map((n) => (n.id === id ? { ...n, read: true } : n));
    this.emit();
  }

  markAllRead(): void {
    this.list = this.list.map((n) => ({ ...n, read: true }));
    this.emit();
  }

  clear(): void {
    this.list = [];
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}

export const notices = new NoticeStore();

// ------------------------------------------------------------------ sounds

const SOUND_KEY = 'cl.sound';

export function soundOn(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setSoundOn(on: boolean): void {
  try {
    localStorage.setItem(SOUND_KEY, on ? 'on' : 'off');
  } catch {
    // stays as it is for this visit
  }
}

/** Tone patterns, [frequency Hz, seconds]: easy to tell apart without looking. */
const PATTERNS: Record<NoticeKind, [number, number][]> = {
  order: [
    [880, 0.12],
    [1175, 0.18],
  ],
  ready: [
    [784, 0.12],
    [988, 0.12],
    [1319, 0.2],
  ],
  bill: [
    [660, 0.15],
    [660, 0.15],
  ],
  alert: [
    [523, 0.25],
    [392, 0.3],
  ],
  urgent: [
    [988, 0.1],
    [988, 0.1],
    [988, 0.1],
    [784, 0.3],
  ],
};

let audio: AudioContext | null = null;

export function playSound(kind: NoticeKind): void {
  if (!soundOn() || typeof window === 'undefined' || !('AudioContext' in window)) return;
  try {
    audio ??= new AudioContext();
    let t = audio.currentTime + 0.02;
    for (const [freq, length] of PATTERNS[kind]) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
      osc.connect(gain).connect(audio.destination);
      osc.start(t);
      osc.stop(t + length + 0.02);
      t += length + 0.06;
    }
  } catch {
    // no sound on this device; the bell still shows it
  }
}
