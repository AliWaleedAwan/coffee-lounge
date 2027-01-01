/** The address guests and new phones reach this shop on (LOCAL_LAN_HOSTING.md §2). */
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import type { FastifyRequest } from 'fastify';

/** Adapters that are never the shop Wi-Fi: Hyper-V, WSL, Docker, VPNs, virtual machines. */
const VIRTUAL =
  /vEthernet|WSL|Hyper-V|Docker|VirtualBox|VMware|Loopback|Tailscale|ZeroTier|Hamachi|TAP|VPN/i;

/** Higher is more likely the router's network: 192.168.x first, link-local (no router) never. */
function rank(name: string, address: string): number {
  if (address.startsWith('169.254.')) return -1;
  let score = 0;
  if (address.startsWith('192.168.')) score = 30;
  else if (address.startsWith('10.')) score = 20;
  else if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) score = 10;
  if (VIRTUAL.test(name)) score -= 25;
  else if (/Wi-?Fi|WLAN|Wireless|Ethernet/i.test(name)) score += 5;
  return score;
}

/** Best LAN IPv4 address of this PC: the router's network, not a virtual or unplugged adapter. */
export function pickLanAddress(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>): string | null {
  let best: { address: string; score: number } | null = null;
  for (const [name, list] of Object.entries(interfaces)) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const score = rank(name, a.address);
      if (score >= 0 && (!best || score > best.score)) best = { address: a.address, score };
    }
  }
  return best?.address ?? null;
}

export function lanAddress(): string | null {
  return pickLanAddress(networkInterfaces());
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
