/** The address guests and new phones reach this shop on (LOCAL_LAN_HOSTING.md §2). */
import { networkInterfaces } from 'node:os';
import type { FastifyRequest } from 'fastify';

/** First LAN IPv4 address of this PC (the static address guests reach). */
export function lanAddress(): string | null {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return null;
}

/** `http://<shop address>:8080`: the configured one, else the address this request came to. */
export function shopBase(
  request: FastifyRequest,
  configured: string | undefined,
  customerPort: number | undefined,
): string | null {
  if (configured) return configured;
  const host = request.hostname.replace(/:\d+$/, '');
  const usable = host && !['localhost', '127.0.0.1', '[::1]'].includes(host) ? host : lanAddress();
  return usable ? `http://${usable}:${String(customerPort ?? 8080)}` : null;
}
