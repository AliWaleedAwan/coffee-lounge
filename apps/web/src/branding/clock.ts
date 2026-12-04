/**
 * Times on every screen in the owner's chosen format (owner's request, Dec 2026): AM/PM or
 * 24-hour, from the setting display.clock_24h, delivered with the branding.
 */
let clock24h = false;

export function setClock24h(value: boolean): void {
  clock24h = value;
}

export function isClock24h(): boolean {
  return clock24h;
}

/** Like Intl.DateTimeFormat('en-GB', options), with the hour in the shop's format. */
export function clockFormat(options: Intl.DateTimeFormatOptions): {
  format: (d: Date | number) => string;
} {
  const cache = new Map<boolean, Intl.DateTimeFormat>();
  return {
    format: (d) => {
      let f = cache.get(clock24h);
      if (!f) {
        f = new Intl.DateTimeFormat('en-GB', {
          ...options,
          ...(options.hour ? { hour12: !clock24h } : {}),
        });
        cache.set(clock24h, f);
      }
      return f.format(d);
    },
  };
}
