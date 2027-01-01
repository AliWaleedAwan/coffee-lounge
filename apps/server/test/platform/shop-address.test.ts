import { describe, expect, it } from 'vitest';
import type { NetworkInterfaceInfo } from 'node:os';
import { pickLanAddress } from '../../src/platform/shop-address.js';

const v4 = (address: string): NetworkInterfaceInfo => ({
  address,
  family: 'IPv4',
  internal: false,
  netmask: '255.255.255.0',
  mac: '00:00:00:00:00:00',
  cidr: null,
});

describe('pickLanAddress', () => {
  it('picks the router Wi-Fi over unplugged and Hyper-V/WSL adapters', () => {
    expect(
      pickLanAddress({
        'Ethernet 2': [v4('169.254.130.12')],
        'vEthernet (Default Switch)': [v4('172.20.208.1')],
        'vEthernet (WSL)': [v4('172.28.224.1')],
        'Wi-Fi': [v4('192.168.18.33')],
      }),
    ).toBe('192.168.18.33');
  });

  it('returns null when only link-local addresses exist', () => {
    expect(pickLanAddress({ Ethernet: [v4('169.254.1.2')] })).toBeNull();
  });
});
