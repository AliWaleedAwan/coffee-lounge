/**
 * What a person may do, as a dozen everyday tasks (owner's request, Dec 2026). Each task is a
 * bundle of permissions switched together; the single permissions stay under "More detail".
 * Protected permissions (who may change permissions, money settings, restore) are not in a bundle.
 */
export interface Task {
  id: string;
  label: string;
  hint: string;
  keys: string[];
}

export const TASKS: Task[] = [
  {
    id: 'orders',
    label: 'Take orders',
    hint: 'Tables, new orders, guest orders',
    keys: ['tables.read', 'menu.read', 'orders.create', 'orders.accept', 'orders.serve'],
  },
  {
    id: 'kitchen',
    label: 'Kitchen screen',
    hint: 'Start, ready, picked up',
    keys: ['kitchen.read', 'kitchen.pickup'],
  },
  {
    id: 'payments',
    label: 'Take payments',
    hint: 'Bills, cash shift, receipts',
    keys: [
      'invoices.read',
      'invoices.lock',
      'payments.collect',
      'receipts.reprint',
      'cash_shifts.operate',
    ],
  },
  {
    id: 'discounts',
    label: 'Give discounts',
    hint: 'Up to their limit',
    keys: ['discounts.apply'],
  },
  {
    id: 'cancel',
    label: 'Cancel items',
    hint: 'Items not made yet',
    keys: ['orders.void'],
  },
  {
    id: 'refunds',
    label: 'Give refunds',
    hint: 'Money back to a customer',
    keys: ['payments.refund_request', 'payments.refund'],
  },
  {
    id: 'menu',
    label: 'Change the menu',
    hint: 'Items, prices, sold out',
    keys: ['menu.read', 'menu.manage', 'menu.price_change', 'menu.availability_toggle'],
  },
  {
    id: 'stock',
    label: 'Manage stock',
    hint: 'Receive, count, waste',
    keys: ['inventory.read', 'inventory.receive', 'inventory.waste', 'inventory.count'],
  },
  {
    id: 'expenses',
    label: 'Record expenses',
    hint: 'Shop spending',
    keys: ['expenses.read', 'expenses.manage'],
  },
  {
    id: 'reports',
    label: 'See reports',
    hint: 'Sales, profit, stock, staff',
    keys: ['reports.sales', 'reports.profit', 'reports.inventory', 'reports.staff'],
  },
  {
    id: 'staff',
    label: 'Add staff and PINs',
    hint: 'Waiters, cashiers, kitchen',
    keys: ['users.manage'],
  },
  {
    id: 'settings',
    label: 'Shop settings',
    hint: 'Locations, tables, devices, printers',
    keys: ['settings.manage', 'tables.read', 'tables.manage', 'devices.manage', 'printers.manage'],
  },
];

export type TaskState = 'on' | 'some' | 'off';

export function taskState(task: Task, has: ReadonlySet<string>): TaskState {
  const n = task.keys.filter((k) => has.has(k)).length;
  return n === task.keys.length ? 'on' : n === 0 ? 'off' : 'some';
}

/**
 * The permissions to switch. Turning a task off leaves alone what another task that is fully on
 * also needs (seeing the menu belongs to taking orders too).
 */
export function taskChanges(task: Task, on: boolean, has: ReadonlySet<string>): string[] {
  if (on) return task.keys.filter((k) => !has.has(k));
  const kept = new Set(
    TASKS.filter((t) => t.id !== task.id && taskState(t, has) === 'on').flatMap((t) => t.keys),
  );
  return task.keys.filter((k) => has.has(k) && !kept.has(k));
}

export interface AccessChange {
  path: string;
  method: 'PUT' | 'DELETE';
  body?: unknown;
}

const REASON = 'Changed on the Users screen';
const why = `?reason=${encodeURIComponent(REASON)}`;

export const roleChange = (role: string, key: string, on: boolean): AccessChange =>
  on
    ? { path: `/roles/${role}/permissions/${key}`, method: 'PUT', body: { reason: REASON } }
    : { path: `/roles/${role}/permissions/${key}${why}`, method: 'DELETE' };

/**
 * One permission for one person. Their own exception goes away where the role already says the
 * same; otherwise an exception is set.
 */
export function personChanges(
  userId: string,
  key: string,
  on: boolean,
  fromRole: boolean,
  override: 'grant' | 'deny' | null,
): AccessChange[] {
  const path = `/users/${userId}/permission-overrides/${key}`;
  if (on === fromRole) return override ? [{ path: `${path}${why}`, method: 'DELETE' }] : [];
  return [{ path, method: 'PUT', body: { effect: on ? 'grant' : 'deny', reason: REASON } }];
}
