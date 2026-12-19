/**
 * A manager looks after staff below them only (owner's request, Dec 2026): cashiers, waiters,
 * kitchen and stock staff. Managers and the owner are the owner's to create and change.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { identityFixture, OWNER, type Client, type IdentityFixture } from '../support/identity.ts';

let fx: IdentityFixture;
let owner: Client;
let manager: Client;
let otherManagerId = '';
let waiterId = '';

async function call(client: Client, method: 'POST' | 'PUT', path: string, payload: object) {
  const res = await client.call({
    method,
    url: `/api/staff/v1${path}`,
    payload,
    ...(method === 'POST' ? { headers: { 'idempotency-key': randomUUID() } } : {}),
  });
  return { status: res.statusCode, body: res.body ? res.json<Record<string, unknown>>() : {} };
}

const newUser = (username: string, roles: string[]) => ({
  username,
  displayName: username,
  password: 'a-long-enough-password-1',
  roles,
});

beforeAll(async () => {
  fx = await identityFixture();
  owner = await fx.loggedIn(OWNER.username, OWNER.password);
  await fx.addUser('ml-mgr', ['manager']);
  otherManagerId = await fx.addUser('ml-mgr2', ['manager']);
  waiterId = await fx.addUser('ml-waiter', ['waiter']);
  const grant = await call(owner, 'PUT', '/roles/manager/permissions/users.manage', {
    reason: 'managers look after staff',
  });
  expect(grant.status, JSON.stringify(grant.body)).toBeLessThan(300);
  manager = await fx.loggedIn('ml-mgr');
});
afterAll(async () => {
  await fx.close();
});

describe('what a manager may do with other users', () => {
  it('adds a waiter or a cashier, never a manager or an owner', async () => {
    expect(
      (await call(manager, 'POST', '/users', newUser('ml-new-waiter', ['waiter']))).status,
    ).toBe(201);
    const mgr = await call(manager, 'POST', '/users', newUser('ml-new-mgr', ['manager']));
    expect(mgr.status).toBe(403);
    expect(String(mgr.body['detail'])).toContain('Only the owner can create a manager');
    expect((await call(manager, 'POST', '/users', newUser('ml-new-own', ['owner']))).status).toBe(
      403,
    );
  });

  it('disables a waiter, never another manager; the owner can', async () => {
    expect(
      (await call(manager, 'POST', `/users/${waiterId}/status`, { status: 'disabled' })).status,
    ).toBeLessThan(300);
    expect(
      (await call(manager, 'POST', `/users/${otherManagerId}/status`, { status: 'disabled' }))
        .status,
    ).toBe(403);
    expect(
      (await call(owner, 'POST', `/users/${otherManagerId}/status`, { status: 'disabled' })).status,
    ).toBeLessThan(300);
  });
});
