/** The Updates card's routes: what the updater saw, Check now, and Update now (owner and managers). */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { identityFixture, OWNER, type Client, type IdentityFixture } from '../support/identity.ts';

let fx: IdentityFixture;
let owner: Client;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cl-update-dir-'));
  process.env['UPDATE_DIR'] = dir;
  fx = await identityFixture();
  owner = await fx.loggedIn(OWNER.username, OWNER.password);
});
afterAll(async () => {
  delete process.env['UPDATE_DIR'];
  await fx.close();
  rmSync(dir, { recursive: true, force: true });
});

const call = (method: 'GET' | 'POST', url: string) =>
  owner.call({
    method,
    url: `/api/staff/v1${url}`,
    ...(method === 'POST' ? { payload: {}, headers: { 'idempotency-key': randomUUID() } } : {}),
  });

describe('updates on the health page', () => {
  it('are for the owner and managers, and nobody else', async () => {
    await fx.addUser('up-mgr', ['manager']);
    await fx.addUser('up-cash', ['cashier']);
    const url = '/api/staff/v1/system/update';
    const manager = await fx.loggedIn('up-mgr');
    const cashier = await fx.loggedIn('up-cash');
    for (const path of [url, `${url}/check`]) {
      const ask = { method: 'POST', url: path, payload: {} } as const;
      const headers = () => ({ 'idempotency-key': randomUUID() });
      // Nothing is ready yet, so Update now is refused for that reason and not for the person.
      expect((await manager.call({ ...ask, headers: headers() })).statusCode).toBe(
        path === url ? 400 : 202,
      );
      expect((await cashier.call({ ...ask, headers: headers() })).statusCode).toBe(403);
    }
    expect((await manager.call({ method: 'GET', url })).statusCode).toBe(200);
    expect((await cashier.call({ method: 'GET', url })).statusCode).toBe(403);
    rmSync(join(dir, 'check'));
  });

  it('shows what the updater saw: the version downloaded and when it last looked', async () => {
    writeFileSync(
      join(dir, 'status.json'),
      JSON.stringify({
        current: '1.0.8',
        available: '1.0.9',
        downloaded: '1.0.9',
        checkedAt: Date.parse('2026-11-27T10:00:00Z'),
        checkError: null,
        state: 'idle',
      }),
    );
    expect((await call('GET', '/system/update')).json()).toMatchObject({
      supported: true,
      current: '1.0.8',
      available: '1.0.9',
      downloaded: '1.0.9',
      checkedAt: '2026-11-27T10:00:00.000Z',
      checking: false,
      state: 'idle',
    });
  });

  it('Check now asks the updater to look at once, and says it is checking', async () => {
    expect((await call('POST', '/system/update/check')).statusCode).toBe(202);
    expect(existsSync(join(dir, 'check'))).toBe(true);
    expect((await call('GET', '/system/update')).json()).toMatchObject({ checking: true });
  });

  it('Update now leaves the request for the updater', async () => {
    expect((await call('POST', '/system/update')).statusCode).toBe(202);
    expect(existsSync(join(dir, 'request'))).toBe(true);
    expect((await call('GET', '/system/update')).json()).toMatchObject({ state: 'requested' });
  });
});
