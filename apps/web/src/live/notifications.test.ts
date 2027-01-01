import { describe, expect, it } from 'vitest';
import { noticeFor, notices } from './notifications.ts';

const hint = (event: string, topics: string[] = [], id = '1') => ({
  id,
  event,
  topics,
  entity: { type: 'x', id, version: null },
});

describe('the bell (Dec 2026)', () => {
  it('rings for what needs someone, and links to it', () => {
    expect(noticeFor(hint('round.submitted', ['floor', 'session:42']))).toMatchObject({
      kind: 'order',
      link: '/sessions/42',
    });
    expect(noticeFor(hint('session.bill_requested', ['cashier', 'session:7']))).toMatchObject({
      kind: 'bill',
      link: '/counter?session=7',
    });
    expect(noticeFor(hint('round.escalated'))?.kind).toBe('urgent');
    expect(noticeFor(hint('alert.raised'))?.kind).toBe('alert');
    // A waiter's or a guest's: the hint does not say which.
    expect(noticeFor(hint('round.placed', ['session:3']))?.text).toBe('New order');
  });

  it('stays quiet for hints that only refresh screens, and counts each hint once', () => {
    expect(noticeFor(hint('menu.changed'))).toBeNull();
    expect(notices.add(hint('alert.raised', [], '9'))).toBe(true);
    expect(notices.add(hint('alert.raised', [], '9'))).toBe(false);
    expect(notices.snapshot().filter((n) => !n.read)).toHaveLength(1);
    notices.markAllRead();
    expect(notices.snapshot().every((n) => n.read)).toBe(true);
  });
});
