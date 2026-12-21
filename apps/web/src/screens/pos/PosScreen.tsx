/**
 * The cashier's till (owner's request, Dec 2026, modelled on the shop's old POS): one screen,
 * nothing to scroll for. The order on the left (sent items and new ones), the items of the
 * chosen category (or every item, compact) in the middle, categories on the right, and every action
 * in the bar at the bottom: totals, discount, paid and balance, send to kitchen, hold,
 * pending orders, complete, other payment, void, reprint and exit.
 *
 * New items stay on this screen until they are sent; the same item again raises its quantity.
 * Complete sends what is new, prepares the bill, applies the discount and takes the payment in
 * one press. Keys: F2 complete (cash), F4 pending orders, F8 send to kitchen, / search.
 */
import { Field, SelectField } from '../../components/Field.tsx';
import { SessionLocation, useLocations, withLocation } from '../../components/Locations.tsx';
import { notices } from '../../live/notifications.ts';
import { Decimal, money } from '@cl/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { api, ApiError, messageOf } from '../../api/client.ts';
import { permissionSet } from '../../auth/session.ts';
import { clockFormat } from '../../branding/clock.ts';
import { useWritesAllowed } from '../../connection/ConnectionBanner.tsx';
import {
  addToCart,
  cartTotal,
  roundBody,
  rupees,
  type CartLine,
  type MenuCategory,
  type MenuItem,
} from '../../order/cart.ts';
import { ItemSheet, noteUse, quickLine, searchItems } from '../../order/Composer.tsx';
import { useBill, useOpenBills, type Bill, type OpenBill } from '../counter/counter-api.ts';
import { useSignedIn } from '../Shell.tsx';

const AMOUNT = /^\d{1,9}(\.\d{1,2})?$/;
const timeOf = clockFormat({ hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dateOf = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
const shortTime = clockFormat({ hour: '2-digit', minute: '2-digit' });
const shortDate = new Intl.DateTimeFormat(undefined, {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

export type PayMethod = 'cash' | 'card' | 'jazzcash' | 'easypaisa' | 'bank';
const METHOD_LABEL: Record<PayMethod, string> = {
  cash: 'Cash',
  card: 'Card',
  jazzcash: 'JazzCash',
  easypaisa: 'Easypaisa',
  bank: 'Bank transfer',
};

const post = <T,>(path: string, body: unknown = {}) =>
  api<T>(path, { method: 'POST', body, idempotencyKey: crypto.randomUUID() });

const readBill = (sessionId: string) => api<Bill>(`/sessions/${sessionId}/bill`);

export interface CompleteInput {
  method: PayMethod;
  /** Bill discount in percent, '' for none. */
  discountPct: string;
  /** Cash handed over ('' = exact). */
  tendered: string;
  reference: string;
}

/**
 * Sends anything new, prepares the bill, applies the discount and takes the whole payment.
 * Each step checks the bill as the server has it, so a retry after an error goes on from
 * where it stopped.
 */
export async function completeOrder(
  sessionId: string,
  cart: readonly CartLine[],
  input: CompleteInput,
): Promise<{ invoiceNo: string | null; change: string | null }> {
  if (cart.length > 0) await post(`/sessions/${sessionId}/rounds`, roundBody(cart));
  let bill = await readBill(sessionId);
  if (bill.lines.length === 0) throw new Error('Nothing on the bill yet: add items first.');
  if (bill.invoice.status === 'open') {
    await post(`/invoices/${bill.invoice.id}/lock`);
    bill = await readBill(sessionId);
  }
  const pct = input.discountPct.trim();
  const hasBillDiscount = bill.discounts.some((d) => d.orderLineId === null && d.kind !== 'comp');
  if (pct && Number(pct) > 0 && !hasBillDiscount && Number(bill.invoice.paidTotal) === 0) {
    await post(`/invoices/${bill.invoice.id}/discounts`, {
      orderLineId: null,
      kind: 'percent',
      value: pct,
      reason: 'Discount at the till',
    });
    bill = await readBill(sessionId);
  }
  const due = bill.invoice.due;
  if (new Decimal(due).lte(0)) return { invoiceNo: bill.invoice.invoiceNo, change: null };
  const transfer = ['jazzcash', 'easypaisa', 'bank'].includes(input.method);
  const tendered = input.tendered.trim() || due;
  const result = await post<{ change: string | null; invoiceNo: string | null }>(
    `/invoices/${bill.invoice.id}/payments`,
    {
      lockVersion: bill.invoice.lockVersion,
      method:
        input.method === 'cash' ? 'cash' : input.method === 'card' ? 'card_manual' : 'transfer',
      amount: due,
      ...(input.method === 'cash' ? { tendered } : {}),
      ...(transfer ? { provider: input.method, confirmed: true } : {}),
      ...(input.reference.trim() && input.method !== 'cash'
        ? { reference: input.reference.trim() }
        : {}),
    },
  );
  return { invoiceNo: result.invoiceNo, change: result.change };
}

/** Cancels what is not made yet, then the order itself. */
async function voidOrder(bill: Bill, reason: string): Promise<void> {
  for (const l of bill.lines) {
    if (l.billableQty > 0)
      await post(`/lines/${l.orderLineId}/cancel`, { qty: l.billableQty, made: false, reason });
  }
  await post(`/sessions/${bill.session.id}/cancel`, { reason });
}

function useClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => {
      setNow(new Date());
    }, 1000);
    return () => {
      window.clearInterval(t);
    };
  }, []);
  return now;
}

const orderName = (b: {
  tableName: string | null;
  customerName: string | null;
  location?: string | null;
}) =>
  withLocation(
    b.tableName ?? (b.customerName ? `Takeaway · ${b.customerName}` : 'Takeaway'),
    b.location,
  );

const KITCHEN = { sent: 'in the kitchen', preparing: 'preparing', ready: 'ready' } as const;

export function PosScreen() {
  const me = useSignedIn();
  const permissions = permissionSet(me);
  const writes = useWritesAllowed();
  const client = useQueryClient();
  const navigate = useNavigate();
  const now = useClock();
  const [params, setParams] = useSearchParams();
  const sessionId = params.get('session');
  const bill = useBill(sessionId);
  const bills = useOpenBills();
  const orderType = bill.data?.session.orderType ?? 'takeaway';
  const menu = useQuery({
    queryKey: ['menu', 'staff', orderType],
    queryFn: ({ signal }) =>
      api<{ categories: MenuCategory[] }>(`/menu?orderType=${orderType}`, { signal }),
    meta: { topics: ['menu'] },
  });
  const categories = menu.data?.categories ?? [];

  const [cart, setCart] = useState<CartLine[]>([]);
  const [category, setCategory] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [discountPct, setDiscountPct] = useState('');
  // The discount box shows only after the cashier presses Discount.
  const [discountOpen, setDiscountOpen] = useState(false);
  const [paidInput, setPaidInput] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ invoiceNo: string | null; change: string | null } | null>(
    null,
  );
  const [dialog, setDialog] = useState<'pending' | 'pay' | 'void' | null>(null);
  const [choosing, setChoosing] = useState<MenuItem | null>(null);
  const search = useRef<HTMLInputElement>(null);
  // Where a new order is served; once it exists its own location counts.
  const locations = useLocations();
  const [newLocation, setNewLocation] = useState('');

  // No category chosen: every item, grouped by category, so the whole menu fits one screen.
  const activeCategory = categories.find((c) => c.id === category);
  const groups: { name: string | null; items: MenuItem[] }[] = query.trim()
    ? [{ name: null, items: searchItems(categories, query) }]
    : activeCategory
      ? [{ name: null, items: activeCategory.items }]
      : categories.map((c) => ({ name: c.name, items: c.items }));
  const shown = groups.flatMap((g) => g.items);

  const b = bill.data;
  const locked = b?.invoice.status === 'locked';
  const settled = b?.invoice.status === 'settled';
  const sentTotal = b ? new Decimal(b.invoice.subtotal) : new Decimal(0);
  const newTotal = new Decimal(cartTotal(cart));
  const total = sentTotal.plus(newTotal);
  const pctOk = discountPct.trim() === '' || /^\d{1,2}(\.\d{1,2})?$|^100$/.test(discountPct.trim());
  const existingDiscount = b ? new Decimal(b.invoice.discountTotal) : new Decimal(0);
  const discount = existingDiscount.gt(0)
    ? existingDiscount
    : pctOk && discountPct.trim()
      ? total.times(discountPct.trim()).dividedBy(100).toDecimalPlaces(0)
      : new Decimal(0);
  const alreadyPaid = b ? new Decimal(b.invoice.paidTotal) : new Decimal(0);
  const payable = Decimal.max(total.minus(discount).minus(alreadyPaid), 0);
  const paidOk = paidInput.trim() === '' || AMOUNT.test(paidInput.trim());
  const paid = paidOk && paidInput.trim() ? new Decimal(paidInput.trim()) : payable;
  const balance = paid.minus(payable);
  const canOrder = permissions.has('orders.create') && !locked && !settled;
  const pendingCount = (bills.data?.items ?? []).filter((x) => x.sessionId !== sessionId).length;

  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['bills'] }),
      client.invalidateQueries({ queryKey: ['bill'] }),
      client.invalidateQueries({ queryKey: ['shift'] }),
    ]);
  };
  const run = async (what: string, job: () => Promise<void>) => {
    if (busy) return;
    setBusy(what);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? messageOf(e) : String(e));
    } finally {
      setBusy(null);
      await refresh();
    }
  };
  const openOrder = (id: string | null) => {
    setCart([]);
    setDiscountPct('');
    setDiscountOpen(false);
    setPaidInput('');
    setDone(null);
    setError(null);
    setDialog(null);
    setParams(id ? { session: id } : {});
  };
  /** The order on screen, or a new takeaway; show = put it on screen (not when holding). */
  const ensureSession = async (show = true): Promise<string> => {
    if (sessionId) return sessionId;
    const s = await post<{ id: string }>(
      '/sessions/takeaway',
      newLocation ? { location: newLocation } : {},
    );
    setNewLocation('');
    if (show) setParams({ session: s.id });
    return s.id;
  };
  const add = (item: MenuItem) => {
    if (!canOrder) return;
    const line = quickLine(item);
    if (!line) {
      setChoosing(item);
      return;
    }
    noteUse(item.id);
    setCart((c) => addToCart(c, line));
    setDone(null);
  };
  const sendToKitchen = (thenClear: boolean) =>
    run('send', async () => {
      const sid = await ensureSession(!thenClear);
      if (cart.length > 0) await post(`/sessions/${sid}/rounds`, roundBody(cart));
      setCart([]);
      if (thenClear) openOrder(null);
    });
  const complete = (method: PayMethod, tendered: string, reference: string) =>
    run('complete', async () => {
      const sid = await ensureSession();
      const r = await completeOrder(sid, cart, { method, discountPct, tendered, reference });
      setCart([]);
      setPaidInput('');
      setDialog(null);
      setDone(r);
    });

  // Keys for the whole till.
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    keys.current = (e) => {
      const typing =
        e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      if (e.key === '/' && !typing) {
        e.preventDefault();
        search.current?.focus();
      } else if (e.key === 'F2') {
        e.preventDefault();
        if (!settled && (cart.length > 0 || (b?.lines.length ?? 0) > 0))
          void complete('cash', paidInput, '');
      } else if (e.key === 'F4') {
        e.preventDefault();
        setDialog('pending');
      } else if (e.key === 'F8') {
        e.preventDefault();
        if (cart.length > 0) void sendToKitchen(false);
      } else if (e.key === 'Escape') {
        setDialog(null);
        setChoosing(null);
      }
    };
  });
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      keys.current(e);
    };
    window.addEventListener('keydown', h);
    return () => {
      window.removeEventListener('keydown', h);
    };
  }, []);

  const lineQty = (key: string, delta: number) => {
    setCart((c) =>
      c.flatMap((l) =>
        l.key !== key ? [l] : l.qty + delta <= 0 ? [] : [{ ...l, qty: l.qty + delta }],
      ),
    );
  };
  const cancelSent = (lineId: string, qty: number) =>
    run('cancel-line', async () => {
      await post(`/lines/${lineId}/cancel`, { qty, made: false, reason: 'Removed at the till' });
    });

  return (
    <div className="pos">
      <header className="pos-head">
        <div className="pos-order-no">
          <span className="muted">Order no</span>
          <strong>{b?.session.sessionNo ?? 'New'}</strong>
        </div>
        <div className="pos-order-name">
          <strong>{b ? orderName(b.session) : 'New takeaway'}</strong>
          <span className="muted">
            Cashier: {me.user.name}
            {b?.invoice.invoiceNo ? ` · Bill ${b.invoice.invoiceNo}` : ''}
          </span>
        </div>
        <div className="pos-location">
          {sessionId && b && !settled ? (
            <SessionLocation
              key={sessionId}
              sessionId={sessionId}
              location={b.session.location ?? null}
              disabled={!permissions.has('orders.create')}
            />
          ) : !sessionId && locations.length > 0 ? (
            <SelectField
              label="Location"
              value={newLocation}
              options={[
                { value: '', label: 'Takeaway' },
                ...locations.map((l) => ({ value: l, label: l })),
              ]}
              onChange={setNewLocation}
            />
          ) : null}
        </div>
        <div className="pos-clock" aria-live="off">
          <strong>{timeOf.format(now)}</strong>
          <span>{dateOf.format(now)}</span>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!writes || busy !== null}
          onClick={() => {
            openOrder(null);
            search.current?.focus();
          }}
        >
          New order
        </button>
      </header>

      <NewOrderNotice
        bills={bills.data?.items ?? []}
        current={sessionId}
        onOpen={(n) => {
          if (n.waiting) void navigate('/approvals');
          else openOrder(n.session);
        }}
        keep={cart.length > 0}
      />

      <section className="pos-order" aria-label="This order">
        <input
          ref={search}
          className="pos-search"
          aria-label="Barcode, item code or name ( / )"
          placeholder="Barcode, code or name, then Enter  ( / )"
          value={query}
          disabled={!canOrder}
          onChange={(e) => {
            setQuery(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              const first = searchItems(categories, query)[0];
              if (first) {
                add(first);
                setQuery('');
              }
            }
          }}
        />
        <div className="pos-lines">
          <table className="data">
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col" className="num">
                  Price
                </th>
                <th scope="col" className="num">
                  Qty
                </th>
                <th scope="col" className="num">
                  Amount
                </th>
                <th scope="col">
                  <span className="visually-hidden">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {b?.lines.map((l) => (
                <tr key={l.orderLineId} className="pos-line-sent">
                  <td>
                    {l.description}
                    {l.modifiers.length > 0 ? (
                      <div className="muted">{l.modifiers.join(', ')}</div>
                    ) : null}
                    <span className="chip chip-ok">Sent</span>
                  </td>
                  <td className="num">{rupees(l.unitPrice)}</td>
                  <td className="num">{l.billableQty}</td>
                  <td className="num">{rupees(l.gross)}</td>
                  <td>
                    {!locked && !settled && permissions.has('orders.void') ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-inline"
                        aria-label={`Remove ${l.description}`}
                        disabled={!writes || busy !== null}
                        onClick={() => {
                          if (window.confirm(`Remove ${l.description} from the order?`))
                            void cancelSent(l.orderLineId, l.billableQty);
                        }}
                      >
                        ✕
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
              {cart.map((l) => (
                <tr key={l.key} className="pos-line-new">
                  <td>
                    {l.itemName}
                    {l.variantName && l.variantName !== 'Regular' ? ` · ${l.variantName}` : ''}
                    {l.optionNames.length > 0 ? (
                      <div className="muted">{l.optionNames.join(', ')}</div>
                    ) : null}
                    <span className="chip chip-warning">New</span>
                  </td>
                  <td className="num">{rupees(l.unitPrice)}</td>
                  <td className="num">
                    <span className="pos-qty">
                      <button
                        type="button"
                        className="btn btn-secondary btn-inline"
                        aria-label={`One less ${l.itemName}`}
                        onClick={() => {
                          lineQty(l.key, -1);
                        }}
                      >
                        −
                      </button>
                      {l.qty}
                      <button
                        type="button"
                        className="btn btn-secondary btn-inline"
                        aria-label={`One more ${l.itemName}`}
                        onClick={() => {
                          lineQty(l.key, 1);
                        }}
                      >
                        +
                      </button>
                    </span>
                  </td>
                  <td className="num">
                    {rupees(money.format(new Decimal(l.unitPrice).times(l.qty)))}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-ghost btn-inline"
                      aria-label={`Remove ${l.itemName}`}
                      onClick={() => {
                        lineQty(l.key, -l.qty);
                      }}
                    >
                      ✕
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {cart.length === 0 && (b?.lines.length ?? 0) === 0 ? (
            <p className="muted pos-empty">
              Tap an item, or scan a barcode. The same item again adds to its quantity.
            </p>
          ) : null}
        </div>
        {locked && !settled ? (
          <p className="muted">
            The bill is prepared. To add items, reopen it from Bills &amp; payments.
          </p>
        ) : null}
      </section>

      <section
        className="pos-items"
        aria-label={query ? 'Search results' : (activeCategory?.name ?? 'All items')}
      >
        <h2 className="pos-items-title">
          {query ? `Search: ${query}` : (activeCategory?.name ?? 'All items')}
        </h2>
        {menu.isError ? (
          <div role="alert" className="banner banner-danger">
            {messageOf(menu.error)}
          </div>
        ) : null}
        <div className="pos-grid">
          {groups.map((g) => (
            <Fragment key={g.name ?? 'items'}>
              {g.name && g.items.length > 0 ? <h3 className="pos-group">{g.name}</h3> : null}
              {g.items.map((item) => {
                const v = item.variants.find((x) => x.isDefault) ?? item.variants[0];
                const soldOut = !item.variants.some((x) => x.available);
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="pos-tile"
                    disabled={!canOrder || soldOut || !writes}
                    onClick={() => {
                      add(item);
                    }}
                  >
                    <span className="pos-tile-name">
                      {item.code ? <span className="muted">{item.code} </span> : null}
                      {item.name}
                    </span>
                    <span className="pos-tile-price">
                      {soldOut ? 'Sold out' : v ? rupees(v.promotionPrice ?? v.price) : ''}
                      {item.variants.length > 1 || item.modifierGroups.length > 0 ? ' …' : ''}
                    </span>
                  </button>
                );
              })}
            </Fragment>
          ))}
        </div>
        {shown.length === 0 && menu.data ? <p className="muted">No items here.</p> : null}
      </section>

      <aside className="pos-side" aria-label="Categories">
        <h2>Categories</h2>
        {/* Every category in view at any height: more columns when there are many. */}
        <div
          className="pos-cats"
          style={{
            gridTemplateColumns: `repeat(${String(Math.ceil((categories.length + 1) / 16))}, minmax(0, 1fr))`,
          }}
        >
          <button
            type="button"
            className="pos-cat"
            aria-pressed={!query && !activeCategory}
            onClick={() => {
              setCategory(null);
              setQuery('');
            }}
          >
            All items
          </button>
          {categories.map((c) => (
            <button
              key={c.id}
              type="button"
              className="pos-cat"
              title={c.name}
              aria-pressed={!query && c.id === activeCategory?.id}
              onClick={() => {
                setCategory(c.id);
                setQuery('');
              }}
            >
              {c.name}
            </button>
          ))}
        </div>
      </aside>

      <footer className="pos-bar" aria-label="Totals and actions">
        <dl className="pos-figures">
          <div>
            <dt>Total</dt>
            <dd>{rupees(money.format(total))}</dd>
          </div>
          {existingDiscount.gt(0) || discountOpen ? (
            <div>
              <dt>
                <label htmlFor="pos-discount">Discount %</label>
              </dt>
              <dd>
                {existingDiscount.gt(0) ? (
                  <>−{rupees(money.format(existingDiscount))}</>
                ) : (
                  <input
                    id="pos-discount"
                    inputMode="decimal"
                    className="pos-input"
                    placeholder="0"
                    aria-invalid={!pctOk}
                    value={discountPct}
                    disabled={settled || !permissions.has('discounts.apply')}
                    onChange={(e) => {
                      setDiscountPct(e.target.value);
                    }}
                  />
                )}
              </dd>
            </div>
          ) : null}
          <div>
            <dt>Payable</dt>
            <dd className="pos-payable">{rupees(money.format(payable))}</dd>
          </div>
          <div>
            <dt>
              <label htmlFor="pos-paid">Paid (cash)</label>
            </dt>
            <dd>
              <input
                id="pos-paid"
                inputMode="decimal"
                className="pos-input"
                placeholder={money.format(payable)}
                aria-invalid={!paidOk}
                value={paidInput}
                disabled={settled}
                onChange={(e) => {
                  setPaidInput(e.target.value);
                }}
              />
            </dd>
          </div>
          <div>
            <dt>{balance.lt(0) ? 'Remaining' : 'Change'}</dt>
            <dd className={balance.lt(0) ? 'pos-short' : ''}>
              {rupees(money.format(balance.abs()))}
            </dd>
          </div>
        </dl>
        <div className="pos-actions">
          {permissions.has('discounts.apply') && existingDiscount.eq(0) && !settled ? (
            <button
              type="button"
              className="btn btn-secondary"
              aria-pressed={discountOpen}
              onClick={() => {
                if (discountOpen) setDiscountPct('');
                setDiscountOpen(!discountOpen);
              }}
            >
              {discountOpen ? 'No discount' : 'Discount'}
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-secondary"
            disabled={!writes || busy !== null || cart.length === 0}
            onClick={() => {
              void sendToKitchen(false);
            }}
          >
            Send to kitchen <kbd>F8</kbd>
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={!writes || busy !== null || (cart.length === 0 && !sessionId) || settled}
            onClick={() => {
              void sendToKitchen(true);
            }}
          >
            Hold order
          </button>
          <button
            type="button"
            className="btn btn-secondary pos-pending-btn"
            onClick={() => {
              setDialog('pending');
            }}
          >
            Pending orders <kbd>F4</kbd>
            {pendingCount > 0 ? <span className="bell-count">{pendingCount}</span> : null}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={
              !writes ||
              busy !== null ||
              settled ||
              (cart.length === 0 && (b?.lines.length ?? 0) === 0)
            }
            onClick={() => {
              setDialog('pay');
            }}
          >
            Card / other payment
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={!writes || busy !== null || !b || settled || !permissions.has('orders.void')}
            onClick={() => {
              setDialog('void');
            }}
          >
            Void order
          </button>
          {settled && permissions.has('receipts.reprint') ? (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!writes || busy !== null}
              onClick={() => {
                void run('reprint', async () => {
                  await post(`/invoices/${b.invoice.id}/receipt/reprint`);
                });
              }}
            >
              Reprint receipt
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              void navigate('/counter');
            }}
          >
            Exit
          </button>
          {settled ? (
            <button
              type="button"
              className="btn btn-primary btn-lg pos-complete"
              onClick={() => {
                openOrder(null);
                search.current?.focus();
              }}
            >
              Next customer
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary btn-lg pos-complete"
              disabled={
                !writes ||
                busy !== null ||
                !pctOk ||
                !paidOk ||
                balance.lt(0) ||
                (cart.length === 0 && (b?.lines.length ?? 0) === 0)
              }
              onClick={() => {
                void complete('cash', paidInput, '');
              }}
            >
              {busy === 'complete'
                ? 'Completing…'
                : `Complete · cash ${rupees(money.format(payable))}`}{' '}
              <kbd>F2</kbd>
            </button>
          )}
        </div>
        {error ? (
          <div role="alert" className="banner banner-danger pos-message">
            {error}
          </div>
        ) : null}
        {done ? (
          <div role="status" className="banner banner-success pos-message">
            Paid{done.invoiceNo ? ` · ${done.invoiceNo}` : ''}
            {done.change && Number(done.change) > 0 ? ` · give change ${rupees(done.change)}` : ''}.
            Press Next customer.
          </div>
        ) : null}
      </footer>

      {choosing ? (
        <div className="pos-dialog-back" role="presentation">
          <div
            className="pos-dialog card"
            role="dialog"
            aria-modal="true"
            aria-label={choosing.name}
          >
            <ItemSheet
              item={choosing}
              onAdd={(line) => {
                noteUse(choosing.id);
                setCart((c) => addToCart(c, line));
                setChoosing(null);
              }}
              onCancel={() => {
                setChoosing(null);
              }}
            />
          </div>
        </div>
      ) : null}

      {dialog === 'pending' ? (
        <PendingOrders
          items={bills.data?.items ?? []}
          current={sessionId}
          onClose={() => {
            setDialog(null);
          }}
          onView={(id) => {
            openOrder(id);
          }}
          canVoid={permissions.has('orders.void')}
          onChanged={refresh}
        />
      ) : null}

      {dialog === 'pay' ? (
        <PayDialog
          payable={payable}
          busy={busy === 'complete'}
          onClose={() => {
            setDialog(null);
          }}
          onPay={(method, tendered, reference) => {
            void complete(method, tendered, reference);
          }}
          error={error}
        />
      ) : null}

      {dialog === 'void' && b ? (
        <VoidDialog
          busy={busy === 'void'}
          onClose={() => {
            setDialog(null);
          }}
          onVoid={(reason) => {
            void run('void', async () => {
              await voidOrder(b, reason);
              openOrder(null);
            });
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * An order placed on a phone or tablet shows here by itself, with its table and place. Opening it
 * is refused while new items wait on this screen, so nothing typed is lost.
 */
function NewOrderNotice({
  bills,
  current,
  onOpen,
  keep,
}: {
  bills: OpenBill[];
  current: string | null;
  onOpen: (n: { session: string; waiting: boolean }) => void;
  keep: boolean;
}) {
  const list = useSyncExternalStore(notices.subscribe, notices.snapshot);
  const fresh = list.filter((n) => n.kind === 'order' && !n.read && n.session !== null);
  const latest = fresh[0];
  const session = latest?.session;
  if (!latest || !session) return null;
  const bill = bills.find((b) => b.sessionId === session);
  const waiting = (bill?.pendingRounds ?? 0) > 0;
  return (
    <div role="status" className="banner banner-info pos-notice">
      <strong>New order{bill ? `: ${orderName(bill)}` : ''}</strong>
      <span>
        {waiting ? 'Waiting to be accepted' : 'Sent to the kitchen'}
        {fresh.length > 1 ? ` · ${String(fresh.length - 1)} more` : ''}
      </span>
      <span className="topbar-spacer" />
      {session !== current || waiting ? (
        <button
          type="button"
          className="btn btn-primary"
          disabled={keep}
          title={keep ? 'Send or hold the order on screen first' : undefined}
          onClick={() => {
            notices.markRead(latest.id);
            onOpen({ session, waiting });
          }}
        >
          {waiting ? 'Accept it' : 'Open'}
        </button>
      ) : null}
      <button
        type="button"
        className="btn btn-ghost"
        aria-label="Close this message"
        onClick={() => {
          notices.markRead(latest.id);
        }}
      >
        ✕
      </button>
    </div>
  );
}

function Dialog({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div
      className="pos-dialog-back"
      role="presentation"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={wide ? 'pos-dialog pos-dialog-wide card stack' : 'pos-dialog card stack'}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="section-head">
          <h2>{title}</h2>
          <button type="button" className="btn btn-ghost" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Pending orders (F4): every open order with its date, time and total; view, complete or delete. */
function PendingOrders({
  items,
  current,
  onClose,
  onView,
  canVoid,
  onChanged,
}: {
  items: OpenBill[];
  current: string | null;
  onClose: () => void;
  onView: (sessionId: string) => void;
  canVoid: boolean;
  onChanged: () => Promise<void>;
}) {
  const writes = useWritesAllowed();
  const [completing, setCompleting] = useState<OpenBill | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const list = items.filter((b) =>
    `${b.sessionNo} ${orderName(b)}`.toLowerCase().includes(q.trim().toLowerCase()),
  );
  if (completing) {
    return (
      <CompleteDialog
        order={completing}
        onBack={() => {
          setCompleting(null);
        }}
        onDone={async () => {
          await onChanged();
        }}
      />
    );
  }
  return (
    <Dialog title={`Pending orders (${String(items.length)})`} onClose={onClose} wide>
      <input
        className="pos-search"
        aria-label="Find an order by number or name"
        placeholder="Find by order number or name"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
        }}
      />
      {error ? (
        <div role="alert" className="banner banner-danger">
          {error}
        </div>
      ) : null}
      <div className="pos-pending-list">
        <table className="data">
          <thead>
            <tr>
              <th scope="col">Order no</th>
              <th scope="col">Order</th>
              <th scope="col">Date</th>
              <th scope="col">Time</th>
              <th scope="col" className="num">
                Total
              </th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {list.map((o) => (
              <tr key={o.sessionId} aria-current={o.sessionId === current ? 'true' : undefined}>
                <td>
                  <strong>{o.sessionNo}</strong>
                </td>
                <td>
                  {orderName(o)}
                  <div className="muted">
                    {o.items} item{o.items === 1 ? '' : 's'}
                    {o.invoiceStatus === 'locked' ? ' · bill ready' : ''}
                    {o.billRequested ? ' · asked for the bill' : ''}
                    {o.pendingRounds > 0
                      ? ' · waiting to be accepted'
                      : o.kitchen
                        ? ` · ${KITCHEN[o.kitchen]}`
                        : ''}
                  </div>
                </td>
                <td>{shortDate.format(new Date(o.openedAt))}</td>
                <td>{shortTime.format(new Date(o.openedAt))}</td>
                <td className="num">{rupees(o.total)}</td>
                <td>
                  <span className="row pos-pending-actions">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        onView(o.sessionId);
                      }}
                    >
                      View
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={!writes || o.items === 0}
                      onClick={() => {
                        setError(null);
                        setCompleting(o);
                      }}
                    >
                      Complete
                    </button>
                    {canVoid ? (
                      <button
                        type="button"
                        className="btn btn-danger"
                        disabled={!writes || busy !== null}
                        onClick={() => {
                          if (
                            !window.confirm(
                              `Delete order ${o.sessionNo}? Items not made yet are cancelled.`,
                            )
                          )
                            return;
                          setBusy(o.sessionId);
                          setError(null);
                          void (async () => {
                            try {
                              await voidOrder(await readBill(o.sessionId), 'Deleted at the till');
                            } catch (e) {
                              setError(messageOf(e));
                            } finally {
                              setBusy(null);
                              await onChanged();
                            }
                          })();
                        }}
                      >
                        {busy === o.sessionId ? 'Deleting…' : 'Delete'}
                      </button>
                    ) : null}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length === 0 ? <p className="muted">No pending orders.</p> : null}
      </div>
    </Dialog>
  );
}

/** Completing a pending order: total, discount %, paid by the customer, remaining or change, confirm. */
function CompleteDialog({
  order,
  onBack,
  onDone,
}: {
  order: OpenBill;
  onBack: () => void;
  onDone: () => Promise<void>;
}) {
  const writes = useWritesAllowed();
  const [method, setMethod] = useState<PayMethod>('cash');
  const [pct, setPct] = useState('');
  const [given, setGiven] = useState('');
  const [reference, setReference] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ invoiceNo: string | null; change: string | null } | null>(
    null,
  );
  const total = new Decimal(order.total);
  const due = new Decimal(order.due);
  const pctOk = pct.trim() === '' || /^\d{1,2}(\.\d{1,2})?$|^100$/.test(pct.trim());
  const discount =
    pctOk && pct.trim() ? due.times(pct.trim()).dividedBy(100).toDecimalPlaces(0) : new Decimal(0);
  const payable = Decimal.max(due.minus(discount), 0);
  const givenOk = given.trim() === '' || AMOUNT.test(given.trim());
  const paid = givenOk && given.trim() ? new Decimal(given.trim()) : payable;
  const remaining = payable.minus(paid);
  const transfer = method === 'jazzcash' || method === 'easypaisa' || method === 'bank';
  const ready =
    writes &&
    !busy &&
    confirmed &&
    pctOk &&
    givenOk &&
    remaining.lte(0) &&
    (!transfer || reference.trim() !== '');
  if (result) {
    return (
      <Dialog title={`Order ${order.sessionNo} paid`} onClose={onBack}>
        <div role="status" className="banner banner-success">
          Paid{result.invoiceNo ? ` · ${result.invoiceNo}` : ''}
          {result.change && Number(result.change) > 0
            ? ` · give change ${rupees(result.change)}`
            : ''}
        </div>
        <button type="button" className="btn btn-primary" onClick={onBack}>
          Back to pending orders
        </button>
      </Dialog>
    );
  }
  return (
    <Dialog title={`Complete order ${order.sessionNo}`} onClose={onBack}>
      <p>
        {orderName(order)} · {order.items} item{order.items === 1 ? '' : 's'}
      </p>
      <dl className="totals">
        <dt>Total bill</dt>
        <dd>{rupees(money.format(total))}</dd>
        {due.lt(total) ? (
          <>
            <dt>Already paid</dt>
            <dd>{rupees(money.format(total.minus(due)))}</dd>
          </>
        ) : null}
        <dt>
          <label htmlFor="c-pct">Discount %</label>
        </dt>
        <dd>
          <input
            id="c-pct"
            className="pos-input"
            inputMode="decimal"
            placeholder="0"
            aria-invalid={!pctOk}
            value={pct}
            onChange={(e) => {
              setPct(e.target.value);
            }}
          />
          {discount.gt(0) ? ` −${rupees(money.format(discount))}` : ''}
        </dd>
        <dt className="total">To pay</dt>
        <dd className="total">{rupees(money.format(payable))}</dd>
      </dl>
      <div className="method-tiles" role="group" aria-label="Payment method">
        {(Object.keys(METHOD_LABEL) as PayMethod[]).map((m) => (
          <button
            key={m}
            type="button"
            className="method-tile"
            aria-pressed={method === m}
            onClick={() => {
              setMethod(m);
            }}
          >
            {METHOD_LABEL[m]}
          </button>
        ))}
      </div>
      {method === 'cash' ? (
        <Field
          label="Paid by the customer (Rs)"
          inputMode="decimal"
          placeholder={money.format(payable)}
          aria-invalid={!givenOk}
          value={given}
          onChange={(e) => {
            setGiven(e.target.value);
          }}
        />
      ) : (
        <Field
          label={`Reference ${transfer ? '(from the app or bank)' : '(optional)'}`}
          value={reference}
          maxLength={60}
          onChange={(e) => {
            setReference(e.target.value);
          }}
        />
      )}
      <p className={remaining.gt(0) ? 'pos-short' : ''}>
        {remaining.gt(0)
          ? `Remaining: ${rupees(money.format(remaining))} more is needed`
          : `Change to give: ${rupees(money.format(remaining.abs()))}`}
      </p>
      <label className="row">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => {
            setConfirmed(e.target.checked);
          }}
        />
        I have received {rupees(money.format(method === 'cash' ? paid : payable))}
      </label>
      {error ? (
        <div role="alert" className="banner banner-danger">
          {error}
        </div>
      ) : null}
      <div className="row">
        <button
          type="button"
          className="btn btn-primary btn-lg"
          disabled={!ready}
          onClick={() => {
            setBusy(true);
            setError(null);
            void (async () => {
              try {
                setResult(
                  await completeOrder(order.sessionId, [], {
                    method,
                    discountPct: pct,
                    tendered: method === 'cash' ? given : '',
                    reference,
                  }),
                );
              } catch (e) {
                setError(messageOf(e));
              } finally {
                setBusy(false);
                await onDone();
              }
            })();
          }}
        >
          {busy ? 'Completing…' : 'Confirm paid'}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onBack}>
          Back
        </button>
      </div>
    </Dialog>
  );
}

/** Card, JazzCash, Easypaisa or bank for the order on screen. */
function PayDialog({
  payable,
  busy,
  onClose,
  onPay,
  error,
}: {
  payable: Decimal;
  busy: boolean;
  onClose: () => void;
  onPay: (method: PayMethod, tendered: string, reference: string) => void;
  error: string | null;
}) {
  const [method, setMethod] = useState<PayMethod>('card');
  const [reference, setReference] = useState('');
  const transfer = method === 'jazzcash' || method === 'easypaisa' || method === 'bank';
  return (
    <Dialog title={`Take ${rupees(money.format(payable))}`} onClose={onClose}>
      <div className="method-tiles" role="group" aria-label="Payment method">
        {(Object.keys(METHOD_LABEL) as PayMethod[])
          .filter((m) => m !== 'cash')
          .map((m) => (
            <button
              key={m}
              type="button"
              className="method-tile"
              aria-pressed={method === m}
              onClick={() => {
                setMethod(m);
              }}
            >
              {METHOD_LABEL[m]}
            </button>
          ))}
      </div>
      <Field
        label={`Reference ${transfer ? '(from the app or bank)' : '(optional)'}`}
        value={reference}
        maxLength={60}
        onChange={(e) => {
          setReference(e.target.value);
        }}
      />
      {error ? (
        <div role="alert" className="banner banner-danger">
          {error}
        </div>
      ) : null}
      <button
        type="button"
        className="btn btn-primary btn-lg"
        disabled={busy || (transfer && reference.trim() === '')}
        onClick={() => {
          onPay(method, '', reference);
        }}
      >
        {busy ? 'Taking payment…' : `Paid by ${METHOD_LABEL[method]} · complete`}
      </button>
    </Dialog>
  );
}

function VoidDialog({
  busy,
  onClose,
  onVoid,
}: {
  busy: boolean;
  onClose: () => void;
  onVoid: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  return (
    <Dialog title="Void this order" onClose={onClose}>
      <p className="muted">
        Items not made yet are cancelled and the order is closed. Items already made can't be voided
        here; a manager voids them as waste on Bills &amp; payments.
      </p>
      <Field
        label="Reason"
        value={reason}
        maxLength={200}
        onChange={(e) => {
          setReason(e.target.value);
        }}
      />
      <button
        type="button"
        className="btn btn-danger"
        disabled={busy || reason.trim().length < 3}
        onClick={() => {
          onVoid(reason.trim());
        }}
      >
        {busy ? 'Voiding…' : 'Void order'}
      </button>
    </Dialog>
  );
}
