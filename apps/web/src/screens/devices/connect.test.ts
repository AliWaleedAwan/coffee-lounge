import { describe, expect, it } from 'vitest';
import { wifiQrText } from './ConnectGuide.tsx';

describe('the Wi-Fi QR code (Dec 2026)', () => {
  it('uses the standard format the phone camera reads, with special characters escaped', () => {
    expect(wifiQrText({ ssid: 'Coffee Lounge', password: 'pass;word', open: false })).toBe(
      'WIFI:T:WPA;S:Coffee Lounge;P:pass\\;word;;',
    );
    expect(wifiQrText({ ssid: 'Guest:1', password: '', open: true })).toBe(
      'WIFI:T:nopass;S:Guest\\:1;;',
    );
  });
});
