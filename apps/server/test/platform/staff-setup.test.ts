/** Phone setup by QR code (Dec 2026): the certificate and the two-step page, on plain HTTP. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { staffSetupRoutes } from '../../src/platform/staff-setup.ts';

const dir = mkdtempSync(join(tmpdir(), 'cl-setup-'));
const cert = join(dir, 'coffee-lounge-root.pem');
writeFileSync(cert, '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n');
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function app(rootCertFile: string | undefined) {
  const a = Fastify();
  staffSetupRoutes(a, { rootCertFile, staffPort: 8443 });
  return a;
}

describe('phone setup pages', () => {
  it('hands out the public root certificate as a CA certificate', async () => {
    const res = await app(cert).inject({ url: '/staff-cert' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/x-x509-ca-cert');
    expect(res.body).toContain('BEGIN CERTIFICATE');
  });

  it('links to the staff app on the same address with the code', async () => {
    const res = await app(cert).inject({
      url: '/staff-setup?code=12345678',
      headers: { host: '192.168.100.250:8080' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('href="https://192.168.100.250:8443/register?code=12345678"');
    expect(res.body).toContain('/staff-cert');
  });

  it('drops anything that is not an 8-digit code', async () => {
    const res = await app(undefined).inject({
      url: '/staff-setup?code=%22%3E%3Cscript%3E',
      headers: { host: '192.168.100.250:8080' },
    });
    expect(res.body).toContain('href="https://192.168.100.250:8443/register"');
    expect(res.body).not.toContain('<script>');
    expect(res.body).not.toContain('/staff-cert');
  });
});
