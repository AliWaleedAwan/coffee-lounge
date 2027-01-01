/**
 * Every staff API route, in one place: used by the API service (main.ts) and by tests,
 * so the route × role matrix (SEC-ALL) always sees the routes that ship.
 */
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { billingRoutes } from './modules/billing/index.ts';
import { deliveryRoutes } from './modules/delivery/index.ts';
import { catalogRoutes } from './modules/catalog/index.ts';
import { floorRoutes } from './modules/floor/index.ts';
import { operationsRoutes } from './modules/operations/index.ts';
import { orderRoutes } from './modules/orders/index.ts';
import { printingRoutes } from './modules/printing/index.ts';
import { purchasingRoutes } from './modules/purchasing/index.ts';
import { importRoutes } from './modules/imports/index.ts';
import { oldPosRoutes } from './modules/oldpos/index.ts';
import { assetRoutes } from './modules/assets/index.ts';
import { auditRoutes } from './modules/audit/index.ts';
import { expenseRoutes } from './modules/expenses/index.ts';
import { backupRoutes } from './modules/backup/index.ts';
import { ledgerRoutes } from './modules/ledger/index.ts';
import { mailRoutes, type MailDeps } from './modules/mail/index.ts';
import { reportRoutes } from './modules/reports/index.ts';
import { demoRoutes } from './modules/demo/index.ts';
import { productRoutes } from './modules/products/index.ts';
import { settingsRoutes } from './modules/settings/index.ts';
import { stockRoutes } from './modules/stock/index.ts';
import { registerStaffIdentity } from './modules/identity/index.ts';
import { liveRoutes, type LiveRouteOptions } from './modules/live/index.ts';
import { systemRoutes } from './modules/system/index.ts';
import type { HealthMonitor } from './platform/health.ts';
import type { LiveHub } from './platform/live-hub.ts';

export interface StaffRouteDeps {
  pool: pg.Pool;
  secureCookies: boolean;
  hub: LiveHub;
  health: HealthMonitor;
  /** Stream timing overrides (tests). */
  live?: Pick<LiveRouteOptions, 'heartbeatMs' | 'revalidateMs'>;
  /** Clock for time-dependent reads such as promotions (tests). */
  now?: () => Date;
  /** Base of the QR links (`http://<shop address>:8080`); default: this PC's LAN address. */
  guestBaseUrl?: string | undefined;
  customerPort?: number | undefined;
  staffPort?: number | undefined;
  /** Where attached bills are kept (FILES_DIR). */
  filesDir: string;
  /** The mailbox key (MAIL_KEY_FILE) and, in tests, the test mail server's TLS trust. */
  mail: MailDeps;
}

export async function registerStaffRoutes(
  app: FastifyInstance,
  deps: StaffRouteDeps,
): Promise<void> {
  await registerStaffIdentity(app, {
    pool: deps.pool,
    secureCookies: deps.secureCookies,
    guestBaseUrl: deps.guestBaseUrl,
    customerPort: deps.customerPort,
    staffPort: deps.staffPort,
  });
  await liveRoutes(app, { pool: deps.pool, hub: deps.hub, ...deps.live });
  await systemRoutes(app, {
    health: deps.health,
    pool: deps.pool,
    updateDir: process.env['UPDATE_DIR'],
  });
  await catalogRoutes(app, {
    pool: deps.pool,
    filesDir: deps.filesDir,
    ...(deps.now ? { now: deps.now } : {}),
  });
  await floorRoutes(app, {
    pool: deps.pool,
    guestBaseUrl: deps.guestBaseUrl,
    customerPort: deps.customerPort,
    ...(deps.now ? { now: deps.now } : {}),
  });
  await orderRoutes(app, { pool: deps.pool, ...(deps.now ? { now: deps.now } : {}) });
  await printingRoutes(app, { pool: deps.pool });
  await settingsRoutes(app, { pool: deps.pool });
  await productRoutes(app, { pool: deps.pool, ...(deps.now ? { now: deps.now } : {}) });
  await demoRoutes(app, { pool: deps.pool, secureCookies: deps.secureCookies });
  await operationsRoutes(app, { pool: deps.pool, ...(deps.now ? { now: deps.now } : {}) });
  await billingRoutes(app, { pool: deps.pool, ...(deps.now ? { now: deps.now } : {}) });
  await deliveryRoutes(app, { pool: deps.pool, ...(deps.now ? { now: deps.now } : {}) });
  await stockRoutes(app, { pool: deps.pool, ...(deps.now ? { now: deps.now } : {}) });
  await purchasingRoutes(app, { pool: deps.pool, ...(deps.now ? { now: deps.now } : {}) });
  await importRoutes(app, { pool: deps.pool, ...(deps.now ? { now: deps.now } : {}) });
  await oldPosRoutes(app, { pool: deps.pool });
  await ledgerRoutes(app, { pool: deps.pool, ...(deps.now ? { now: deps.now } : {}) });
  await auditRoutes(app, { pool: deps.pool });
  await reportRoutes(app, { pool: deps.pool, ...(deps.now ? { now: deps.now } : {}) });
  await assetRoutes(app, { pool: deps.pool, ...(deps.now ? { now: deps.now } : {}) });
  await mailRoutes(app, {
    pool: deps.pool,
    mail: deps.mail,
    ...(deps.now ? { now: deps.now } : {}),
  });
  await backupRoutes(app, {
    pool: deps.pool,
    offsite: { keyFile: deps.mail.keyFile, ...(deps.mail.tls ? { tls: deps.mail.tls } : {}) },
  });
  await expenseRoutes(app, {
    pool: deps.pool,
    filesDir: deps.filesDir,
    ...(deps.now ? { now: deps.now } : {}),
  });
}
