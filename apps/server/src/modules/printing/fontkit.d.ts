/** fontkit ships no types; only what `glyphs.ts` uses. */
declare module 'fontkit' {
  export function openSync(path: string): unknown;
}
