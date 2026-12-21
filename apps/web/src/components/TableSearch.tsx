/**
 * A search box above every list on every screen (owner's request, Dec 2026). Any table with
 * 5 or more rows gets one; typing hides the rows that do not contain the words. Added here once
 * for the whole app, so new screens get it too. A table opts out with data-no-search.
 */
import { useEffect, type RefObject } from 'react';

const MIN_ROWS = 5;

/** True when every word of the query is somewhere in the row's text. */
export function rowMatches(text: string, query: string): boolean {
  const hay = text.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

function rows(table: HTMLTableElement): HTMLTableRowElement[] {
  return [...table.tBodies].flatMap((b) => [...b.rows]);
}

export function useTableSearch(root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const box = root.current;
    if (!box) return;
    const boxes = new Map<HTMLTableElement, HTMLInputElement>();

    const filter = (table: HTMLTableElement, query: string) => {
      for (const r of rows(table))
        r.hidden = query.trim() !== '' && !rowMatches(r.innerText, query);
    };

    const scan = () => {
      for (const [table, input] of boxes) {
        if (!table.isConnected) {
          input.parentElement?.remove();
          boxes.delete(table);
        } else if (input.value) filter(table, input.value);
      }
      for (const table of box.querySelectorAll<HTMLTableElement>('table')) {
        if (boxes.has(table) || table.dataset.noSearch !== undefined) continue;
        if (table.closest('.shell-till, .pos-dialog')) continue;
        if (rows(table).length < MIN_ROWS) continue;
        const wrap = document.createElement('div');
        wrap.className = 'table-search';
        const input = document.createElement('input');
        input.type = 'search';
        input.placeholder = 'Search this list…';
        input.setAttribute('aria-label', 'Search this list');
        input.addEventListener('input', () => {
          filter(table, input.value);
        });
        wrap.append(input);
        const anchor = table.closest('.table-scroll') ?? table;
        anchor.parentElement?.insertBefore(wrap, anchor);
        boxes.set(table, input);
      }
    };

    let frame = 0;
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(scan);
    });
    observer.observe(box, { childList: true, subtree: true });
    scan();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      for (const input of boxes.values()) input.parentElement?.remove();
    };
  }, [root]);
}
