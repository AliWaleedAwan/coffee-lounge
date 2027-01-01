import { afterEach, expect, it, vi } from 'vitest';
import { newId } from './new-id.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('makes a different UUID each time, also where the browser has no randomUUID (plain HTTP)', () => {
  const real = globalThis.crypto;
  vi.stubGlobal('crypto', {
    getRandomValues: (a: Uint8Array<ArrayBuffer>) => real.getRandomValues(a),
  });
  const ids = Array.from({ length: 200 }, newId);
  expect(new Set(ids).size).toBe(200);
  for (const id of ids)
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
