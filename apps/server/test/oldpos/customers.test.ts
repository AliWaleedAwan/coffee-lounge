/** Staff add customers on the Customers screen (owner's request, Dec 2026). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { identityFixture, OWNER, type Client, type IdentityFixture } from '../support/identity.ts';

let fx: IdentityFixture;
let owner: Client;
const url = '/api/staff/v1/customers';
const mobile = `0300${String(Date.now()).slice(-7)}`;

beforeAll(async () => {
  fx = await identityFixture({ sessionRole: 'cl_app' });
  owner = await fx.loggedIn(OWNER.username, OWNER.password);
});

afterAll(async () => {
  await fx.close();
});

describe('adding a customer', () => {
  it('saves the customer under the normal mobile form, audited, and finds it', async () => {
    const res = await owner.call({
      method: 'POST',
      url,
      payload: { mobile: `+92 ${mobile.slice(1)}`, name: '  Sana   Tariq ', location: 'Block 4' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json<{ mobile: string }>().mobile).toBe(mobile);
    const found = await owner.call({ method: 'GET', url: `${url}?q=${mobile.slice(-6)}` });
    expect(found.json<{ items: { name: string; location: string }[] }>().items).toContainEqual(
      expect.objectContaining({ name: 'Sana Tariq', location: 'Block 4' }),
    );
    const { rows } = await fx.pool.query(
      "SELECT 1 FROM cl.audit_events WHERE action = 'customer.create'",
    );
    expect(rows.length).toBeGreaterThan(0);
  });

  it('refuses the same mobile twice, and a number that is not a mobile', async () => {
    const again = await owner.call({ method: 'POST', url, payload: { mobile, name: 'Other' } });
    expect(again.statusCode).toBe(400);
    expect(again.body).toContain('already saved');
    const bad = await owner.call({ method: 'POST', url, payload: { mobile: '12', name: 'X' } });
    expect(bad.statusCode).toBe(400);
  });
});
