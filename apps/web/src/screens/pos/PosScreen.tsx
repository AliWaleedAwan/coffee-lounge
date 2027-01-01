/**
 * The cashier's till (owner's requests, Dec 2026 and Jan 2027): one screen, nothing to scroll
 * for. The order on the left, narrow; the whole menu beside it, each category's name with its
 * items beneath; every action in the bar at the bottom. A new order is a takeaway, a service
 * (dine-in at one of the shop's locations) or a delivery with the customer's details.
 *
 * New items stay on this screen until they are sent. Send to kitchen clears the screen for the
 * next order; the sent one waits in Pending orders. Complete prepares the bill, applies the
 * discount, takes the payment and the tip in one press, and prints the customer's bill only.
 * Keys: F2 complete (cash), F4 pending orders, F8 send to kitchen, / search.
 */
import { Field, SelectField } from '../../components/Field.tsx';
import {
  SessionLocation,
  typeName,
  useLocations,
  withLocation,
} from '../../components/Locations.tsx';
import { notices } from '../../live/notifications.ts';
import { Decimal, money } from '@cl/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { api, ApiError, messageOf, ShownError } from '../../api/client.ts';
import { permissionSet } from '../../auth/session.ts';
import { clockFormat } from '../../branding/clock.ts';
import { useWritesAllowed } from '../../connection/ConnectionBanner.tsx';
import {
  addToCart,
  cartTotal,
  roundBody,
  rupees,
  STAFF_QTY,
  type CartLine,
  type MenuCategory,
  type MenuItem,
} from '../../order/cart.ts';
import { ItemSheet, noteUse, quickLine, searchItems } from '../../order/Composer.tsx';
import { useBill, useOpenBills, type Bill, type OpenBill } from '../counter/counter-api.ts';
import { PaidOrders, PaymentMethods } from '../counter/PaymentMethods.tsx';
import { DeliveryLocationField, knownCustomer } from '../delivery/customer.tsx';
import { useSignedIn } from '../Shell.tsx';
import { MenuBoard } from './MenuBoard.tsx';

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
  /** For the staff, on top of the bill; '' for none. */
  tip: string;
}

/**
 * Sends anything new (to the kitchen's screen; only the bill prints here), prepares the bill, applies the discount and takes the whole payment.
 * Each step checks the bill as the server has it, so a retry after an error goes on from
 * where it stopped.
 */
export async function completeOrder(
  sessionId: string,
  cart: readonly CartLine[],
  input: CompleteInput,
  /** The new items are on the order: a retry after a later error must not send them again. */
  onSent: () => void = () => undefined,
): Promise<{ invoiceNo: string | null; change: string | null }> {
  if (cart.length > 0) {
    await post(`/sessions/${sessionId}/rounds`, { ...roundBody(cart), printSlips: false });
    onSent();
  }
  let bill = await readBill(sessionId);
  if (bill.lines.length === 0) throw new ShownError('Nothing on the bill yet: add items first.');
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
  const tip = input.tip.trim() && Number(input.tip) > 0 ? money.format(new Decimal(input.tip)) : '';
  const tendered = input.tendered.trim() || money.format(new Decimal(due).plus(tip || 0));
  const result = await post<{ change: string | null; invoiceNo: string | null }>(
    `/invoices/${bill.invoice.id}/payments`,
    {
      lockVersion: bill.invoice.lockVersion,
      method:
        input.method === 'cash' ? 'cash' : input.method === 'card' ? 'card_manual' : 'transfer',
      amount: due,
      ...(tip ? { tip } : {}),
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

type OrderType = 'takeaway' | 'dine_in' | 'delivery';
const TYPE_LABEL: Record<OrderType, string> = {
  takeaway: 'Takeaway',
  dine_in: 'Service',
  delivery: 'Delivery',
};

const orderName = (b: {
  orderType: string;
  tableName: string | null;
  customerName: string | null;
  location?: string | null;
}) => {
  const type = typeName(b.orderType);
  return withLocation(
    b.tableName ?? (b.customerName ? `${type} · ${b.customerName}` : type),
    b.location,
  );
};

/** The customer of a delivery, as the rider needs them. */
interface Customer {
  name: string;
  phone: string;
  location: string;
  notes: string;
}
const NO_CUSTOMER: Customer = { name: '', phone: '', location: '', notes: '' };
const customerReady = (c: Customer): boolean =>
  /^[0-9 +()-]{4,20}$/.test(c.phone.trim()) && c.location.trim().length > 0;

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
  const [newType, setNewType] = useState<OrderType>('takeaway');
  const orderType = sessionId ? (bill.data?.session.orderType ?? newType) : newType;
  const menu = useQuery({
    queryKey: ['menu', 'staff', orderType],
    queryFn: ({ signal }) =>
      api<{ categories: MenuCategory[] }>(`/menu?orderType=${orderType}`, { signal }),
    meta: { topics: ['menu'] },
  });
  const categories = menu.data?.categories ?? [];

  const [cart, setCart] = useState<CartLine[]>([]);
  const [query, setQuery] = useState('');
  const [discountPct, setDiscountPct] = useState('');
  // The discount box shows only after the cashier presses Discount.
  const [discountOpen, setDiscountOpen] = useState(false);
  const [paidInput, setPaidInput] = useState('');
  const [tipInput, setTipInput] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ invoiceNo: string | null; change: string | null } | null>(
    null,
  );
  /** The order just sent, so the cleared screen still says what happened. */
  const [sent, setSent] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'pending' | 'pay' | 'void' | 'customer' | 'method' | null>(
    null,
  );
  const [choosing, setChoosing] = useState<MenuItem | null>(null);
  const search = useRef<HTMLInputElement>(null);
  // Where a new order is served; once it exists its own location counts.
  const locations = useLocations();
  const [newLocation, setNewLocation] = useState('');
  const [customer, setCustomer] = useState<Customer>(NO_CUSTOMER);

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
  const tipOk = tipInput.trim() === '' || AMOUNT.test(tipInput.trim());
  const tip = tipOk && tipInput.trim() ? new Decimal(tipInput.trim()) : new Decimal(0);
  const toPay = Decimal.max(total.minus(discount).minus(alreadyPaid), 0);
  // What the customer hands over: the bill, and the tip for the staff on top of it.
  const payable = toPay.plus(tip);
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
    setQuery('');
    setNewType('takeaway');
    setNewLocation('');
    setCustomer(NO_CUSTOMER);
    setTipInput('');
    setSent(null);
    setDiscountPct('');
    setDiscountOpen(false);
    setPaidInput('');
    setDone(null);
    setError(null);
    setDialog(null);
    setParams(id ? { session: id } : {});
  };
  /**
   * The order on screen, or a new one of the chosen type. It is put on screen at once, so a
   * step that fails afterwards is tried again on the same order.
   */
  const ensureSession = async (): Promise<{ id: string; sessionNo: string }> => {
    if (sessionId) return { id: sessionId, sessionNo: b?.session.sessionNo ?? '' };
    if (newType === 'delivery' && !customerReady(customer)) {
      setDialog('customer');
      throw new ShownError('Enter the phone number and the delivery location first.');
    }
    const s =
      newType === 'delivery'
        ? await post<{ sessionId: string; sessionNo: string }>('/sessions/delivery', {
            channel: 'phone',
            paymentMode: 'cod_cash',
            customerPhone: customer.phone.trim(),
            address: customer.location.trim(),
            ...(customer.name.trim() ? { customerName: customer.name.trim() } : {}),
            ...(customer.notes.trim() ? { notes: customer.notes.trim() } : {}),
          }).then((d) => ({ id: d.sessionId, sessionNo: d.sessionNo }))
        : newType === 'dine_in'
          ? await post<{ id: string; sessionNo: string }>(
              '/sessions/service',
              newLocation ? { location: newLocation } : {},
            )
          : await post<{ id: string; sessionNo: string }>('/sessions/takeaway', {});
    setParams({ session: s.id });
    return s;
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
    setSent(null);
  };
  /** Sends the new items, then clears the screen for the next order (owner, Jan 2027). */
  const sendToKitchen = () =>
    run('send', async () => {
      const s = await ensureSession();
      await post(`/sessions/${s.id}/rounds`, roundBody(cart));
      openOrder(null);
      setSent(s.sessionNo);
      search.current?.focus();
    });
  const complete = (method: PayMethod, tendered: string, reference: string) =>
    run('complete', async () => {
      const { id } = await ensureSession();
      const r = await completeOrder(
        id,
        cart,
        { method, discountPct, tendered, reference, tip: tipInput },
        () => {
          setCart([]);
        },
      );
      setPaidInput('');
      setTipInput('');
      setDialog(null);
      setDone(r);
    });

  const hasItems = cart.length > 0 || (b?.lines.length ?? 0) > 0;
  const canSend = writes && busy === null && canOrder && cart.length > 0;
  const canComplete =
    writes && busy === null && !settled && pctOk && paidOk && tipOk && balance.gte(0) && hasItems;

  // Keys for the whole till; an open dialog has its own buttons.
  const covered = dialog !== null || choosing !== null;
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
        if (canComplete && !covered) void complete('cash', paidInput, '');
      } else if (e.key === 'F4') {
        e.preventDefault();
        setDialog('pending');
      } else if (e.key === 'F8') {
        e.preventDefault();
        if (canSend && !covered) void sendToKitchen();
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
        {sessionId ? (
          <div className="pos-order-name">
            <strong>{b ? orderName(b.session) : 'Opening…'}</strong>
            {b?.invoice.invoiceNo ? (
              <span className="muted">Bill {b.invoice.invoiceNo}</span>
            ) : null}
          </div>
        ) : (
          <div className="pos-types" role="group" aria-label="Type of order">
            {(Object.keys(TYPE_LABEL) as OrderType[])
              .filter((t) => t !== 'delivery' || permissions.has('delivery.create'))
              .map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={newType === t}
                  onClick={() => {
                    setNewType(t);
                    if (t === 'delivery') setDialog('customer');
                  }}
                >
                  {TYPE_LABEL[t]}
                </button>
              ))}
          </div>
        )}
        <div className="pos-location">
          {sessionId && b && !settled && orderType === 'dine_in' ? (
            <SessionLocation
              key={sessionId}
              sessionId={sessionId}
              location={b.session.location ?? null}
              disabled={!permissions.has('orders.create')}
            />
          ) : !sessionId && newType === 'dine_in' && locations.length > 0 ? (
            <SelectField
              label="Location"
              value={newLocation}
              options={[
                { value: '', label: 'No location' },
                ...locations.map((l) => ({ value: l, label: l })),
              ]}
              onChange={setNewLocation}
            />
          ) : !sessionId && newType === 'delivery' ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setDialog('customer');
              }}
            >
              {customerReady(customer)
                ? `${customer.name.trim() || customer.phone.trim()} · ${customer.location}`
                : 'Customer details'}
            </button>
          ) : null}
        </div>
        <span className="topbar-spacer" />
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
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            void navigate('/counter');
          }}
        >
          Exit
        </button>
      </header>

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
                    {l.billableQty > 1 ? (
                      <div className="muted">{rupees(l.unitPrice)} each</div>
                    ) : null}
                  </td>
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
                    {l.qty > 1 ? <div className="muted">{rupees(l.unitPrice)} each</div> : null}
                  </td>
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
                        disabled={l.qty >= STAFF_QTY}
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
        {cart.length > 0 && (b?.lines.length ?? 0) > 0 ? (
          <p className="muted">Shaded items are not sent yet.</p>
        ) : null}
        {locked && !settled ? (
          <p className="muted">
            The bill is prepared. To add items, reopen it from Bills &amp; payments.
          </p>
        ) : null}
      </section>

      <div className="pos-notes">
        <NewOrderNotice
          bills={bills.data?.items ?? []}
          current={sessionId}
          onOpen={(n) => {
            if (n.waiting) void navigate('/approvals');
            else openOrder(n.session);
          }}
          keep={cart.length > 0}
        />
        {error ? (
          <div role="alert" className="banner banner-danger">
            {error}
          </div>
        ) : null}
        {done ? (
          <div role="status" className="banner banner-success">
            Paid{done.invoiceNo ? ` · ${done.invoiceNo}` : ''}
            {done.change && Number(done.change) > 0 ? ` · give change ${rupees(done.change)}` : ''}.
            Press Next customer.
          </div>
        ) : null}
        {sent !== null ? (
          <div role="status" className="banner banner-success">
            Order {sent} is sent to the kitchen. Ready for the next customer.
          </div>
        ) : null}
      </div>

      <div className="pos-board">
        {menu.isError ? (
          <div role="alert" className="banner banner-danger">
            {messageOf(menu.error)}
          </div>
        ) : null}
        <MenuBoard
          key={orderType}
          categories={categories}
          query={query}
          disabled={!canOrder || !writes}
          loaded={menu.isSuccess}
          onPick={add}
        />
      </div>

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
          {settled ? null : (
            <div>
              <dt>
                <label htmlFor="pos-tip">Tip</label>
              </dt>
              <dd>
                <input
                  id="pos-tip"
                  inputMode="decimal"
                  className="pos-input pos-input-small"
                  placeholder="0"
                  aria-invalid={!tipOk}
                  value={tipInput}
                  onChange={(e) => {
                    setTipInput(e.target.value);
                  }}
                />
              </dd>
            </div>
          )}
          <div>
            <dt>{tip.gt(0) ? 'Payable + tip' : 'Payable'}</dt>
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
            disabled={!canSend}
            onClick={() => {
              void sendToKitchen();
            }}
          >
            {busy === 'send' ? 'Sending…' : 'Send to kitchen'} <kbd>F8</kbd>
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
            disabled={!writes || busy !== null || settled || !hasItems || !pctOk || !tipOk}
            onClick={() => {
              setDialog('pay');
            }}
          >
            Card / other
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
          {settled && permissions.has('payments.refund_request') ? (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!writes || busy !== null}
              onClick={() => {
                setDialog('method');
              }}
            >
              Change payment method
            </button>
          ) : null}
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
              disabled={!canComplete}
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
              maxQty={STAFF_QTY}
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
          canChangeMethod={permissions.has('payments.refund_request')}
          onChanged={refresh}
        />
      ) : null}

      {dialog === 'customer' ? (
        <CustomerDialog
          value={customer}
          onClose={() => {
            setDialog(null);
          }}
          onSave={(c) => {
            setCustomer(c);
            setError(null);
            setDialog(null);
            search.current?.focus();
          }}
        />
      ) : null}

      {dialog === 'method' && b ? (
        <Dialog
          title={`Change the payment method · order ${b.session.sessionNo}`}
          onClose={() => {
            setDialog(null);
          }}
          wide
        >
          <PaymentMethods invoiceId={b.invoice.id} />
        </Dialog>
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
          title={keep ? 'Send the order on screen to the kitchen first' : undefined}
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
  canChangeMethod,
  onChanged,
}: {
  items: OpenBill[];
  current: string | null;
  onClose: () => void;
  onView: (sessionId: string) => void;
  canVoid: boolean;
  canChangeMethod: boolean;
  onChanged: () => Promise<void>;
}) {
  const writes = useWritesAllowed();
  const [completing, setCompleting] = useState<OpenBill | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [paid, setPaid] = useState(false);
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
    <Dialog
      title={paid ? 'Paid orders' : `Pending orders (${String(items.length)})`}
      onClose={onClose}
      wide
    >
      {canChangeMethod ? (
        <div className="row" role="group" aria-label="Which orders">
          {[false, true].map((p) => (
            <button
              key={String(p)}
              type="button"
              className={paid === p ? 'btn btn-primary' : 'btn btn-secondary'}
              aria-pressed={paid === p}
              onClick={() => {
                setPaid(p);
              }}
            >
              {p ? 'Paid' : 'Pending'}
            </button>
          ))}
        </div>
      ) : null}
      {paid ? <PaidOrders /> : null}
      {paid ? null : (
        <>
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
                                  await voidOrder(
                                    await readBill(o.sessionId),
                                    'Deleted at the till',
                                  );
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
        </>
      )}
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
  const [tipInput, setTipInput] = useState('');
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
  const tipOk = tipInput.trim() === '' || AMOUNT.test(tipInput.trim());
  const tip = tipOk && tipInput.trim() ? new Decimal(tipInput.trim()) : new Decimal(0);
  const payable = Decimal.max(due.minus(discount), 0).plus(tip);
  const givenOk = given.trim() === '' || AMOUNT.test(given.trim());
  const paid = givenOk && given.trim() ? new Decimal(given.trim()) : payable;
  const remaining = payable.minus(paid);
  const transfer = method === 'jazzcash' || method === 'easypaisa' || method === 'bank';
  const ready =
    writes &&
    !busy &&
    confirmed &&
    pctOk &&
    tipOk &&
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
        <dt>
          <label htmlFor="c-tip">Tip</label>
        </dt>
        <dd>
          <input
            id="c-tip"
            className="pos-input"
            inputMode="decimal"
            placeholder="0"
            aria-invalid={!tipOk}
            value={tipInput}
            onChange={(e) => {
              setTipInput(e.target.value);
            }}
          />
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
          maxLength={32}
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
                    tip: tipInput,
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
        maxLength={32}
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

/** Who a delivery is for: phone and location are needed, name and rider notes help. */
function CustomerDialog({
  value,
  onClose,
  onSave,
}: {
  value: Customer;
  onClose: () => void;
  onSave: (customer: Customer) => void;
}) {
  const [c, setC] = useState(value);
  const set = (key: keyof Customer) => (v: string) => {
    setC((now) => ({ ...now, [key]: v }));
  };
  return (
    <Dialog title="Delivery: customer details" onClose={onClose}>
      <form
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (customerReady(c)) onSave(c);
        }}
      >
        <div className="row">
          <Field
            label="Phone"
            inputMode="tel"
            autoFocus
            autoComplete="off"
            maxLength={20}
            value={c.phone}
            onChange={(e) => {
              set('phone')(e.target.value);
            }}
            onBlur={() => {
              void knownCustomer(c.phone).then((known) => {
                if (!known) return;
                setC((now) => ({
                  ...now,
                  name: now.name || (known.name ?? ''),
                  location: now.location || (known.location ?? ''),
                }));
              });
            }}
          />
          <Field
            label="Name"
            autoComplete="off"
            maxLength={60}
            value={c.name}
            onChange={(e) => {
              set('name')(e.target.value);
            }}
          />
        </div>
        <DeliveryLocationField value={c.location} onChange={set('location')} />
        <Field
          label="Rider notes (optional)"
          autoComplete="off"
          maxLength={200}
          value={c.notes}
          onChange={(e) => {
            set('notes')(e.target.value);
          }}
        />
        <div className="row">
          <button type="submit" className="btn btn-primary btn-lg" disabled={!customerReady(c)}>
            Use these details
          </button>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Back
          </button>
        </div>
      </form>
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
