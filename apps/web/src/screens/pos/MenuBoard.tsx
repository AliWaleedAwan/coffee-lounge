/**
 * The items on the cashier's screen: every category's name with its items beneath, sized so the
 * whole menu shows at once (menu-fit.ts). A category's name shows that category alone, in
 * larger boxes; a search shows what it finds.
 */
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { rupees, type MenuCategory, type MenuItem } from '../../order/cart.ts';
import { searchItems } from '../../order/Composer.tsx';
import { fitMenu } from './menu-fit.ts';

/** The size of an element, kept up to date as the window changes. */
function useSize(): [(el: HTMLElement | null) => void, { width: number; height: number }] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!el || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => {
      setSize({ width: el.clientWidth, height: el.clientHeight });
    });
    watch.observe(el);
    return () => {
      watch.disconnect();
    };
  }, [el]);
  return [setEl, size];
}

export function MenuBoard({
  categories,
  query,
  disabled,
  onPick,
  loaded,
}: {
  categories: MenuCategory[];
  query: string;
  disabled: boolean;
  onPick: (item: MenuItem) => void;
  loaded: boolean;
}) {
  const [only, setOnly] = useState<string | null>(null);
  const [box, size] = useSize();
  const filled = useMemo(() => categories.filter((c) => c.items.length > 0), [categories]);
  const fit = useMemo(
    () =>
      fitMenu(
        filled.map((c) => c.items.length),
        size.width || 1000,
        size.height || 600,
      ),
    [filled, size],
  );
  const searching = query.trim() !== '';
  const chosen = searching ? undefined : filled.find((c) => c.id === only);
  const title = searching ? `Search: ${query.trim()}` : (chosen?.name ?? 'All items');
  const items = searching ? searchItems(categories, query) : (chosen?.items ?? []);
  const tile = (item: MenuItem) => (
    <Tile
      key={item.id}
      item={item}
      disabled={disabled}
      onPick={() => {
        onPick(item);
      }}
    />
  );

  return (
    <section className="pos-items" aria-label={title}>
      {searching || chosen ? (
        <>
          <div className="pos-items-head">
            <h2>{title}</h2>
            {chosen ? (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setOnly(null);
                }}
              >
                All items
              </button>
            ) : null}
          </div>
          <div className="pos-grid">{items.map(tile)}</div>
          {items.length === 0 ? <p className="muted">No items here.</p> : null}
        </>
      ) : (
        <div
          ref={box}
          className={fit.fits ? 'pos-menu' : 'pos-menu pos-menu-scrolls'}
          style={
            {
              '--tile-height': `${String(fit.tileHeight)}px`,
              '--tile-font': `${String(fit.fontSize)}px`,
            } as CSSProperties
          }
        >
          {fit.rows.map((row) => (
            <div
              key={row.groups[0]?.index}
              className="pos-menu-row"
              style={{ gridTemplateColumns: `repeat(${String(row.columns)}, minmax(0, 1fr))` }}
            >
              {row.groups.map((g) => {
                const c = filled[g.index];
                if (!c) return null;
                return (
                  <div
                    key={c.id}
                    role="group"
                    aria-label={c.name}
                    className="pos-menu-group"
                    style={{
                      gridColumn: `span ${String(g.columns)}`,
                      gridTemplateColumns: `repeat(${String(g.columns)}, minmax(0, 1fr))`,
                    }}
                  >
                    <button
                      type="button"
                      className="pos-menu-name"
                      title={`Show only ${c.name}`}
                      aria-label={`Show only ${c.name}`}
                      onClick={() => {
                        setOnly(c.id);
                      }}
                    >
                      <span>{c.name}</span>
                    </button>
                    {c.items.map(tile)}
                  </div>
                );
              })}
            </div>
          ))}
          {loaded && filled.length === 0 ? <p className="muted">No items here.</p> : null}
        </div>
      )}
    </section>
  );
}

function Tile({
  item,
  disabled,
  onPick,
}: {
  item: MenuItem;
  disabled: boolean;
  onPick: () => void;
}) {
  const v = item.variants.find((x) => x.isDefault) ?? item.variants[0];
  const soldOut = !item.variants.some((x) => x.available);
  const price = v ? rupees(v.promotionPrice ?? v.price) : '';
  const choices = item.variants.length > 1 || item.modifierGroups.length > 0;
  return (
    <button
      type="button"
      className="pos-tile"
      title={item.name}
      aria-label={`${item.name}, ${soldOut ? 'sold out' : price}${choices ? ', with choices' : ''}`}
      disabled={disabled || soldOut}
      onClick={onPick}
    >
      {/* The price comes first so the name flows around it: always shown, however long the name. */}
      <span className="pos-tile-text">
        <span className="pos-tile-price">
          {soldOut ? 'Sold out' : price.replace('Rs ', '')}
          {choices ? '+' : ''}
        </span>
        {item.code ? <span className="muted">{item.code} </span> : null}
        {item.name}
      </span>
    </button>
  );
}
