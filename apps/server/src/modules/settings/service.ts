/**
 * Owner settings (DECISIONS.md §4, UI_UX.md "Settings", AT-130). Each editable setting has
 * a rule here; a change is checked, written with the row's version (a stale screen gets
 * 409), audited, and takes effect at once: the services read settings when they use them.
 *
 * The shop's time zone is shown but set at installation. The business-day start (owner's
 * request, Dec 2026) the owner may move, but only between days: with no table, bill or cash
 * shift open. Business dates already written keep their day; only what comes after moves.
 */
import { brandColourProblem } from '@cl/shared';
import { z } from 'zod';
import type { Who } from '../catalog/index.ts';
import { writeAudit } from '../../platform/audit.ts';
import type { Queryable } from '../../platform/db/pool.ts';
import type { Tx } from '../../platform/db/tx.ts';
import { AppError } from '../../platform/errors.ts';
import { publish } from '../../platform/outbox.ts';
import { readSetting, shopTimeZone } from '../../platform/settings.ts';
import { REPORT_FOLDER, tryFolder } from './report-folder.ts';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'a time like 08:00');
const minutes = (max: number) => z.number().int().min(1).max(max);

export const BUSINESS_HOURS = z.object({ opens: time, closes: time }).strict();

/** A list the owner keeps: at least one name, each named once (any case). */
const names = (most: number) =>
  z
    .array(z.string().trim().min(2, 'at least 2 characters each').max(60))
    .min(1, 'at least one')
    .max(most, `at most ${String(most)}`)
    .refine(
      (list) => new Set(list.map((n) => n.toLowerCase())).size === list.length,
      'each name once',
    );
const nameList = names(30);

export interface SettingRule {
  label: string;
  group:
    | 'Orders'
    | 'Tables'
    | 'Delivery'
    | 'Billing'
    | 'Stock'
    | 'Assets'
    | 'Privacy'
    | 'Security'
    | 'Shop'
    | 'Reports';
  hint: string;
  schema: z.ZodType;
  editable: boolean;
  /** Money and control parameters: owner-only `settings.financial` (RBAC.md 🔒, RBAC review 5.6). */
  financial?: true;
}

export const SETTINGS: Readonly<Record<string, SettingRule>> = {
  'shop.timezone': {
    label: 'Time zone',
    group: 'Shop',
    hint: 'Set at installation',
    schema: z.string(),
    editable: false,
  },
  'shop.business_day_cutoff': {
    label: 'Business day starts at',
    group: 'Shop',
    hint: 'Sales before this time count for the day before, e.g. 03:00 for a day of 3 am to 3 am. Change it only when no table, bill or cash shift is open',
    schema: time,
    editable: true,
    financial: true,
  },
  'shop.business_hours': {
    label: 'Guests can order by QR',
    group: 'Shop',
    hint: 'Outside these hours guests can see the menu but not order; staff can always order. The same time twice means always open',
    schema: BUSINESS_HOURS,
    editable: true,
  },
  // Owner's requests (Jan 2027): numbers without a date, no approval, the old till's slips.
  'orders.next_number': {
    label: 'Order numbers continue from',
    group: 'Orders',
    hint: 'The next order gets this number, then one more each time, never starting again. It must be higher than every number used so far, e.g. one more than the old till’s last slip',
    schema: z.number().int().min(1).max(999_999_999),
    editable: true,
  },
  'orders.guest_approval': {
    label: 'Staff accept guests’ orders first',
    group: 'Orders',
    hint: 'Off: an order from a guest’s phone or the order screen goes straight to the kitchen. On: it waits under Approvals',
    schema: z.boolean(),
    editable: true,
  },
  'printing.slip_style': {
    label: 'Letters on the order slips',
    group: 'Orders',
    hint: 'Like the old till’s slips, or the printer’s own letters (choose these if a printer cannot print the slips)',
    schema: z.enum(['picture', 'text']),
    editable: true,
  },
  'orders.price_lock_minutes': {
    label: 'Price held for a sent order (minutes)',
    group: 'Orders',
    hint: 'A price that rises after a guest sent the order is honoured this long (D-08)',
    schema: minutes(240),
    editable: true,
  },
  'orders.escalation_minutes': {
    label: 'Waiting order goes to managers after (minutes)',
    group: 'Orders',
    hint: 'D-36',
    schema: minutes(60),
    editable: true,
  },
  'orders.takeaway_unpaid_expiry_minutes': {
    label: 'Unpaid counter-QR order cancels after (minutes)',
    group: 'Orders',
    hint: 'D-40',
    schema: minutes(240),
    editable: true,
  },
  'orders.uncollected_alert_minutes': {
    label: 'Alert when an item waits for pickup (minutes)',
    group: 'Orders',
    hint: 'D-33',
    schema: minutes(240),
    editable: true,
  },
  'orders.pickup_marks_served_dine_in': {
    label: 'Picked up means served at the table',
    group: 'Orders',
    hint: 'Turn off if waiters mark serving separately (D-33)',
    schema: z.boolean(),
    editable: true,
  },
  'sessions.stale_alert_hours': {
    label: 'Alert when a table is open longer than (hours)',
    group: 'Tables',
    hint: 'D-10',
    schema: z.number().int().min(1).max(24),
    editable: true,
  },
  'menu.show_photos': {
    label: 'Show menu photos to guests and waiters',
    group: 'Tables',
    hint: 'Add a photo to an item under Menu. Items without a photo show just their name and price',
    schema: z.boolean(),
    editable: true,
  },
  'floor.locations': {
    label: 'Locations (where guests sit)',
    group: 'Tables',
    hint: 'One per line, e.g. Lounge. Offered when an order is taken; give each table its location under Floor, Tables & QR codes',
    schema: nameList,
    editable: true,
  },
  // Owner's request (Jan 2027): the places riders go, chosen on the cashier screen.
  'delivery.locations': {
    label: 'Delivery locations',
    group: 'Delivery',
    hint: 'One per line, e.g. Gate No. 7. Offered for a delivery on the cashier screen and under Delivery',
    schema: names(200),
    editable: true,
  },
  'billing.cash_rounding_unit': {
    label: 'Round bills to',
    group: 'Billing',
    hint: 'D-16',
    schema: z.enum(['1.00', '5.00', '10.00']),
    editable: true,
    financial: true,
  },
  'inventory.count_variance_pct': {
    label: 'Stock count needs approval above (%)',
    group: 'Stock',
    hint: 'D-18',
    schema: z.number().min(0).max(100),
    editable: true,
    financial: true,
  },
  'inventory.count_variance_amount': {
    label: 'Stock count needs approval above (Rs)',
    group: 'Stock',
    hint: 'D-18',
    schema: z.string().regex(/^\d{1,9}\.\d{2}$/, 'an amount like 1000.00'),
    editable: true,
    financial: true,
  },
  'refunds.reasons': {
    label: 'Refund reasons offered',
    group: 'Billing',
    hint: 'One per line; the person refunding picks one and can add a note (step 5.2)',
    schema: nameList,
    editable: true,
  },
  'assets.categories': {
    label: 'Asset categories offered',
    group: 'Assets',
    hint: 'One per line; others typed on an asset are kept too',
    schema: nameList,
    editable: true,
  },
  'assets.locations': {
    label: 'Places offered for assets',
    group: 'Assets',
    hint: 'One per line',
    schema: nameList,
    editable: true,
  },
  'privacy.delivery_pii_retention_months': {
    label: 'Delivery customer details kept for (months)',
    group: 'Privacy',
    hint: 'Names, phones and addresses are removed after this (D-25)',
    schema: z.number().int().min(1).max(120),
    editable: true,
  },
  // Owner's request (Dec 2026): AM/PM or 24-hour times on every screen.
  'display.clock_24h': {
    label: 'Show times in 24-hour format',
    group: 'Shop',
    hint: 'Off: times show as 3:05 pm. On: 15:05',
    schema: z.boolean(),
    editable: true,
  },
  // Owner's request (Dec 2026): where the day-wise Excel files are kept, on the shop PC.
  'reports.sale_folder': {
    label: 'Folder for the sale files',
    group: 'Reports',
    hint: 'On the shop PC, e.g. D:\\Coffee Lounge Reports. An existing Items Wise Sale Details.xlsx there is continued. Empty: not used',
    schema: REPORT_FOLDER,
    editable: true,
  },
  'reports.purchase_folder': {
    label: 'Folder for the purchase files',
    group: 'Reports',
    hint: 'On the shop PC; may be the same folder. An existing Items Wise Purchase Details.xlsx there is continued. Empty: not used',
    schema: REPORT_FOLDER,
    editable: true,
  },
  // Owner's request (Nov 2026): the owner sets these; 0 is never. Read at every request.
  'security.logout_counter_minutes': {
    label: 'Counter PC and stock devices log out after',
    group: 'Security',
    hint: 'Minutes without a touch. Never: only the 12-hour limit of a login applies',
    schema: z.number().int().min(0).max(720),
    editable: true,
    financial: true,
  },
  'security.logout_manager_minutes': {
    label: 'Manager devices log out after',
    group: 'Security',
    hint: 'Minutes without a touch. Never: only the 12-hour limit of a login applies',
    schema: z.number().int().min(0).max(720),
    editable: true,
    financial: true,
  },
  'security.logout_waiter_minutes': {
    label: 'Waiter phones and tablets log out after',
    group: 'Security',
    hint: 'Minutes without a touch. Never: only the 12-hour limit of a login applies',
    schema: z.number().int().min(0).max(720),
    editable: true,
    financial: true,
  },
};

export async function listSettings(db: Queryable) {
  const { rows } = await db.query<{
    key: string;
    value: unknown;
    version: number;
    updated_at: Date;
  }>('SELECT key, value, version, updated_at FROM cl.system_settings ORDER BY key');
  const { rows: orders } = await db.query<{ next: number }>(
    'SELECT (last_value + CASE WHEN is_called THEN 1 ELSE 0 END)::int AS next FROM cl.order_numbers',
  );
  return {
    items: rows.flatMap((r) => {
      const rule = SETTINGS[r.key];
      if (!rule) return [];
      return [
        {
          key: r.key,
          // The number the next order really gets, not the one typed in once.
          value: r.key === 'orders.next_number' ? (orders[0]?.next ?? r.value) : r.value,
          version: r.version,
          label: rule.label,
          group: rule.group,
          hint: rule.hint,
          editable: rule.editable,
          financial: rule.financial === true,
          updatedAt: r.updated_at.toISOString(),
        },
      ];
    }),
    branding: await readBranding(db),
  };
}

/** Moving the start of the day in the middle of one would split it: only between days. */
async function requireBetweenDays(tx: Tx): Promise<void> {
  const { rows } = await tx.query<{ sessions: number; shifts: number }>(
    `SELECT (SELECT count(*)::int FROM cl.dining_sessions
              WHERE status IN ('open','checkout_requested','checkout_locked')) AS sessions,
            (SELECT count(*)::int FROM cl.cash_shifts WHERE status = 'open') AS shifts`,
  );
  const open = rows[0];
  if (open && (open.sessions > 0 || open.shifts > 0)) {
    throw new AppError(
      'VALIDATION_FAILED',
      `Close the day first: ${String(open.sessions)} table or takeaway bills and ${String(open.shifts)} cash shifts are open. Then change when the business day starts.`,
    );
  }
}

/**
 * A number an order has never comes back. Upwards is always fine; downwards only to put a wrong
 * number right before orders used it. Numbers from before 0046 began with the day and month and
 * were used again each year, so they do not count.
 */
async function continueOrdersFrom(tx: Tx, next: number): Promise<void> {
  // Waits for the orders being saved, whose numbers nobody can see yet.
  await tx.query(`SELECT pg_advisory_xact_lock(hashtext('order_numbers'))`);
  const { rows } = await tx.query<{ coming: string; highest: string }>(
    `SELECT (SELECT last_value + CASE WHEN is_called THEN 1 ELSE 0 END FROM cl.order_numbers)::text AS coming,
            (SELECT COALESCE(max(s.session_no::bigint), 0) FROM cl.dining_sessions s
              WHERE s.session_no ~ '^[0-9]{1,15}$'
                AND (s.session_no !~ ('^' || to_char(s.business_date, 'DDMM') || '[0-9]{4}$')
                     OR EXISTS (SELECT 1 FROM cl.order_rounds r
                                 WHERE r.session_id = s.id AND r.round_ref = s.session_no)))::text AS highest`,
  );
  const highest = Number(rows[0]?.highest ?? 0);
  if (next < Number(rows[0]?.coming ?? 0) && next <= highest) {
    throw new AppError(
      'VALIDATION_FAILED',
      `Order ${String(highest)} is taken already. Choose a higher number.`,
    );
  }
  await tx.query(`SELECT setval('cl.order_numbers', $1, false)`, [next]);
}

export async function updateSetting(
  tx: Tx,
  who: Who,
  key: string,
  input: { value: unknown; expectedVersion: number },
  can: (permission: string) => boolean = () => false,
): Promise<{ key: string; version: number }> {
  const rule = SETTINGS[key];
  if (!rule?.editable) throw new AppError('NOT_FOUND', 'No such setting can be changed');
  if (rule.financial && !can('settings.financial')) {
    throw new AppError('FORBIDDEN', `${rule.label} is the owner’s to change (settings.financial)`);
  }
  if (key === 'shop.business_day_cutoff') await requireBetweenDays(tx);
  const parsed = rule.schema.safeParse(input.value);
  if (!parsed.success) {
    throw new AppError(
      'VALIDATION_FAILED',
      `${rule.label}: ${parsed.error.issues[0]?.message ?? 'not valid'}`,
    );
  }
  if (key === 'reports.sale_folder' || key === 'reports.purchase_folder')
    await tryFolder(String(parsed.data));
  const { rows: before } = await tx.query<{ value: unknown }>(
    'SELECT value FROM cl.system_settings WHERE key = $1 FOR UPDATE',
    [key],
  );
  const { rows } = await tx.query<{ version: number }>(
    `UPDATE cl.system_settings SET value = $3, updated_by = $4 WHERE key = $1 AND version = $2
     RETURNING version`,
    [key, input.expectedVersion, JSON.stringify(parsed.data), who.actor.userId],
  );
  const version = rows[0]?.version;
  if (version === undefined) {
    throw new AppError(
      'STALE_STATE',
      'Someone changed this setting meanwhile. Check it and try again.',
    );
  }
  // Last: a count that moved stays moved, also when the change is refused.
  if (key === 'orders.next_number') await continueOrdersFrom(tx, Number(parsed.data));
  await writeAudit(tx, who, {
    action: 'settings.update',
    entityType: 'setting',
    after: { key, value: parsed.data },
    before: { key, value: before[0]?.value },
  });
  return { key, version };
}

// ---------------------------------------------------------------- branding (DEC-14)

const receiptWording = z.object({
  shopName: z.string().min(1),
  addressLine: z.string().nullable(),
  phone: z.string().nullable(),
  footer: z.string(),
});

/** The shop's name and brand colour, for every screen and the guest app. */
export async function readBranding(db: Queryable) {
  const { rows } = await db.query<{ definition: unknown; version: number }>(
    `SELECT definition, version FROM cl.ticket_templates WHERE kind = 'receipt' AND is_active`,
  );
  const wording = receiptWording.parse(rows[0]?.definition);
  return {
    ...wording,
    primary: await readSetting(db, 'brand.primary', z.string()),
    version: rows[0]?.version ?? 1,
  };
}

export interface BrandingInput {
  expectedVersion: number;
  shopName: string;
  addressLine: string | null;
  phone: string | null;
  footer: string;
  primary: string;
}

/** Shop name and receipt wording (the receipt template) and the brand colour, together. */
export async function updateBranding(tx: Tx, who: Who, input: BrandingInput) {
  const problem = brandColourProblem(input.primary);
  if (problem)
    throw new AppError('VALIDATION_FAILED', `Brand colour: ${problem}`, { field: 'primary' });
  const { rows } = await tx.query<{ id: string; definition: Record<string, unknown> }>(
    `SELECT id::text, definition FROM cl.ticket_templates WHERE kind = 'receipt' AND is_active
       AND version = $1 FOR UPDATE`,
    [input.expectedVersion],
  );
  const template = rows[0];
  if (!template) {
    throw new AppError(
      'STALE_STATE',
      'Someone changed the branding meanwhile. Check it and try again.',
    );
  }
  const definition = {
    ...template.definition,
    shopName: input.shopName,
    addressLine: input.addressLine,
    phone: input.phone,
    footer: input.footer,
  };
  await tx.query('UPDATE cl.ticket_templates SET definition = $2 WHERE id = $1', [
    template.id,
    JSON.stringify(definition),
  ]);
  await tx.query(
    `UPDATE cl.system_settings SET value = $1, updated_by = $2 WHERE key = 'brand.primary'`,
    [JSON.stringify(input.primary.toUpperCase()), who.actor.userId],
  );
  await writeAudit(tx, who, {
    action: 'settings.branding',
    entityType: 'setting',
    before: template.definition,
    after: { ...definition, primary: input.primary.toUpperCase() },
  });
  await publish(tx, {
    type: 'settings.changed',
    entityType: 'setting',
    entityId: '0',
    topics: ['menu'],
  });
  return readBranding(tx);
}

// ---------------------------------------------------------------- business hours

/** Shop-local "HH:MM" of an instant. */
function localTime(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
}

/**
 * Whether guests may order by QR now. Hours may pass midnight (opens 08:00, closes 01:00);
 * equal times mean always open.
 */
export async function guestOrderingOpen(
  db: Queryable,
  now: Date,
): Promise<{ open: boolean; opens: string; closes: string }> {
  const hours = await readSetting(db, 'shop.business_hours', BUSINESS_HOURS);
  if (hours.opens === hours.closes) return { open: true, ...hours };
  const t = localTime(now, await shopTimeZone(db));
  const open =
    hours.opens < hours.closes
      ? t >= hours.opens && t < hours.closes
      : t >= hours.opens || t < hours.closes;
  return { open, ...hours };
}
