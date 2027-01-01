/**
 * Setting up a staff phone by scanning one QR code (owner's request, Dec 2026). Served on the
 * customer port, plain HTTP, which a new phone can open before it trusts the shop certificate:
 *
 *   GET /staff-cert              the shop's public root certificate, nothing secret
 *   GET /staff-setup?code=...    two steps: install that certificate, then open the staff app,
 *                                which registers with the code from the link
 *
 * The code is the same one-time, 10-minute registration code a manager creates under Devices;
 * this page only carries it into the staff app's address. Without the code it still helps.
 */
import { readFile } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';

export interface StaffSetupOptions {
  /** The shop's public root certificate (PEM); absent in development. */
  rootCertFile: string | undefined;
  staffPort: number;
}

const escape = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${String(c.charCodeAt(0))};`);

export function staffSetupPage(staffUrl: string, hasCert: boolean): string {
  const url = escape(staffUrl);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Coffee Lounge staff setup</title>
<style>
body{font:17px/1.5 system-ui,sans-serif;margin:0;padding:20px;background:#FAF7F2;color:#2b211c}
main{max-width:520px;margin:auto}h1{font-size:1.4rem}
ol{padding-left:1.2rem}li{margin:0 0 1.2rem}
a.btn{display:block;text-align:center;padding:14px;border-radius:10px;background:#6B4435;color:#fff;text-decoration:none;font-weight:700;margin:.5rem 0}
.muted{color:#6b5d55;font-size:.95rem}
</style></head><body><main>
<h1>Set up this phone for staff</h1>
<p class="muted">Two taps. Keep this phone on the shop Wi-Fi.</p>
<ol>
${
  hasCert
    ? `<li><strong>Install the shop certificate</strong> (only the first time on this phone; already done? go to step 2).
<a class="btn" href="/staff-cert">Download the certificate</a>
<span class="muted"><b>Android:</b> Settings → Security → Encryption &amp; credentials → Install a certificate → CA certificate → choose the file.<br>
<b>iPhone:</b> open this page in Safari. After the download: Settings → General → VPN &amp; Device Management → install; then General → About → Certificate Trust Settings → turn it on.<br>
Videos: <a href="https://www.youtube.com/results?search_query=android+install+CA+certificate+from+file">Android</a> · <a href="https://www.youtube.com/results?search_query=iphone+install+and+trust+certificate+profile">iPhone</a></span></li>`
    : ''
}
<li><strong>Open the staff app.</strong> It registers this phone by itself.
<a class="btn" href="${url}">Open the staff app</a>
<span class="muted">Add it to the home screen from the browser menu, so it opens like an app.</span></li>
</ol>
<p class="muted">The code in this link works once, for 10 minutes. If it has run out, ask the manager for a new QR code.</p>
</main></body></html>`;
}

export function staffSetupRoutes(app: FastifyInstance, options: StaffSetupOptions): void {
  app.get('/staff-cert', async (_request, reply) => {
    if (!options.rootCertFile) return reply.code(404).send('No shop certificate on this server');
    const pem = await readFile(options.rootCertFile);
    return reply
      .header('Content-Type', 'application/x-x509-ca-cert')
      .header('Content-Disposition', 'attachment; filename="coffee-lounge-root.crt"')
      .header('Cache-Control', 'no-store')
      .send(pem);
  });

  app.get('/staff-setup', async (request, reply) => {
    const raw = (request.query as Record<string, unknown>)['code'];
    const code = typeof raw === 'string' && /^\d{8}$/.test(raw) ? raw : '';
    const host = request.hostname.replace(/:\d+$/, '');
    const staffUrl = `https://${host}:${String(options.staffPort)}/register${code ? `?code=${code}` : ''}`;
    return reply
      .header('Content-Type', 'text/html; charset=utf-8')
      .header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
      .send(staffSetupPage(staffUrl, Boolean(options.rootCertFile)));
  });
}
