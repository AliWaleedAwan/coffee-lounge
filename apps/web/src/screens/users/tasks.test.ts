import { describe, expect, it } from 'vitest';
import { personChanges, taskChanges, TASKS, taskState, type Task } from './tasks.ts';

const task = (id: string): Task => {
  const t = TASKS.find((x) => x.id === id);
  if (!t) throw new Error(id);
  return t;
};

describe('tasks in place of single permissions', () => {
  it('a task is on, partly on or off', () => {
    const kitchen = task('kitchen');
    expect(taskState(kitchen, new Set())).toBe('off');
    expect(taskState(kitchen, new Set(['kitchen.read']))).toBe('some');
    expect(taskState(kitchen, new Set(['kitchen.read', 'kitchen.pickup']))).toBe('on');
  });

  it('turning on adds only what is missing', () => {
    expect(taskChanges(task('kitchen'), true, new Set(['kitchen.read']))).toEqual([
      'kitchen.pickup',
    ]);
  });

  it('turning off keeps what another task that is on still needs', () => {
    const has = new Set([...task('orders').keys, ...task('menu').keys]);
    expect(taskChanges(task('menu'), false, has)).not.toContain('menu.read');
    expect(taskChanges(task('menu'), false, has)).toContain('menu.manage');
    expect(taskChanges(task('menu'), false, new Set(task('menu').keys))).toContain('menu.read');
  });

  it('never includes a protected permission', () => {
    const keys = TASKS.flatMap((t) => t.keys);
    for (const k of ['roles.manage', 'settings.financial', 'backup.restore'])
      expect(keys).not.toContain(k);
  });

  it('for a person: an exception is set, or taken away when the role says the same', () => {
    expect(personChanges('7', 'orders.void', false, true, null)).toMatchObject([
      { method: 'PUT', body: { effect: 'deny' } },
    ]);
    expect(personChanges('7', 'orders.void', true, true, 'deny')).toMatchObject([
      { method: 'DELETE' },
    ]);
    expect(personChanges('7', 'orders.void', true, false, null)).toMatchObject([
      { method: 'PUT', body: { effect: 'grant' } },
    ]);
    expect(personChanges('7', 'orders.void', true, false, 'deny')).toMatchObject([
      { method: 'PUT', body: { effect: 'grant' } },
    ]);
    expect(personChanges('7', 'orders.void', false, false, 'grant')).toMatchObject([
      { method: 'DELETE' },
    ]);
  });
});
