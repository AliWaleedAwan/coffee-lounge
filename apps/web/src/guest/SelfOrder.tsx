/**
 * The shop's own order screen (owner's request, Jan 2027): a tablet or PC keeps `/self-order`
 * open, and a customer or a waiter orders on it without a PIN or login. A welcome asks for the
 * name, the mobile number and the location; then the items are chosen and sent: the kitchen's and the customer's slips print, and the
 * screen shows the order number and is ready for the next person.
 *
 * Nothing of one person is left for the next: the cart lives in this page only, and an order
 * left standing is cleared after a while.
 */
import { useMutation, useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { newId } from '../api/new-id.ts';
import { applyBranding } from '../branding/brand.ts';
import { Field } from '../components/Field.tsx';
import { Composer } from '../order/Composer.tsx';
import { roundBody, rupees, type CartLine, type MenuCategory } from '../order/cart.ts';
import { GUEST_API, GuestError, guestApi, shortLines } from './api.ts';

interface Screen {
  branding: { shopName: string; primary: string };
  hours: { open: boolean; opens: string; closes: string };
  locations: string[];
  categories: MenuCategory[];
}

interface Sent {
  orderNo: string;
  total: string;
  waiting: boolean;
}

/** How long an untouched order number or order stays before the screen asks, and then clears. */
const DONE_MS = 30_000;
const LEFT_MS = 3 * 60_000;
const ASK_MS = 30_000;
/** Any of these means someone is still there. */
const SIGNS = ['pointerdown', 'click', 'keydown', 'input', 'scroll'] as const;
const TAKEAWAY = 'takeaway';

interface Who {
  name: string;
  phone: string;
  /** '' until chosen; TAKEAWAY, or 'at:' and one of the shop's locations. */
  place: string;
}
const NOBODY: Who = { name: '', phone: '', place: '' };
const placeName = (w: Who) => (w.place === TAKEAWAY ? 'Takeaway' : w.place.slice(3));

export function SelfOrder() {
  const [cart, setCart] = useState<CartLine[]>([]);
  const [who, setWho] = useState<Who>(NOBODY);
  const [started, setStarted] = useState(false);
  // One key for one order: a second press after a lost connection cannot order twice (AT-24).
  const [sendKey, setSendKey] = useState(() => newId());
  const [person, setPerson] = useState(0);
  const [asking, setAsking] = useState(false);
  const screen = useQuery({
    queryKey: ['self-order'],
    queryFn: ({ signal }) => guestApi<Screen>('/self-order', { signal }),
    meta: { topics: ['menu'] },
    // No visit, so no live stream: prices and what has run out are asked for each minute.
    refetchInterval: 60_000,
  });
  const primary = screen.data?.branding.primary;
  const shopName = screen.data?.branding.shopName ?? 'Coffee Lounge';
  useEffect(() => {
    if (primary) applyBranding({ shopName, primary });
  }, [primary, shopName]);

  const send = useMutation({
    mutationFn: () =>
      guestApi<Sent>('/self-order/rounds', {
        method: 'POST',
        body: {
          ...roundBody(cart),
          customerName: who.name.trim(),
          customerPhone: who.phone,
          location: who.place === TAKEAWAY ? null : placeName(who),
        },
        idempotencyKey: sendKey,
      }),
    onError: (error) => {
      // The shop answered: the next press is a new try. No answer: the same order again.
      if (error instanceof GuestError && error.status > 0) setSendKey(newId());
    },
  });
  const change = (lines: CartLine[]) => {
    setCart(lines);
    setSendKey(newId());
    send.reset();
  };
  const { reset } = send;
  const startAgain = useCallback(() => {
    setCart([]);
    setWho(NOBODY);
    setStarted(false);
    setAsking(false);
    setSendKey(newId());
    setPerson((n) => n + 1);
    reset();
  }, [reset]);

  const sent = send.data;
  const begun =
    started || cart.length > 0 || who.name !== '' || who.phone !== '' || who.place !== '';
  useEffect(() => {
    if (!sent && !begun) return;
    const quiet = sent ? DONE_MS : LEFT_MS;
    const ask = () => {
      setAsking(true);
      timer = setTimeout(startAgain, ASK_MS);
    };
    let timer = setTimeout(ask, quiet);
    const touched = () => {
      clearTimeout(timer);
      setAsking(false);
      timer = setTimeout(ask, quiet);
    };
    for (const sign of SIGNS) document.addEventListener(sign, touched, true);
    return () => {
      clearTimeout(timer);
      for (const sign of SIGNS) document.removeEventListener(sign, touched, true);
    };
  }, [sent, begun, startAgain]);

  const data = screen.data;
  return (
    <div className="guest self-order">
      <header className="topbar">
        <span className="brand-mark">{shopName}</span>
        <span className="topbar-spacer" />
        {begun && !sent ? (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={send.isPending}
            onClick={startAgain}
          >
            Start again
          </button>
        ) : null}
      </header>
      <main className="main stack" id="main">
        {sent ? (
          <div className="card stack self-order-done" role="status">
            <h1>Thank you!</h1>
            <p>Your order number is</p>
            <p className="self-order-number">{sent.orderNo}</p>
            <p>
              {sent.waiting
                ? 'A member of staff will confirm your order.'
                : 'Your order will be served shortly. Please take your slip.'}
            </p>
            <p className="muted">Total {rupees(sent.total)}</p>
            <button type="button" className="btn btn-primary btn-lg" onClick={startAgain}>
              New order
            </button>
          </div>
        ) : !data ? (
          <p className="muted" role="status">
            {screen.isError ? screen.error.message : 'Loading the menu…'}
          </p>
        ) : !started ? (
          <Welcome
            shopName={shopName}
            hours={data.hours}
            locations={data.locations}
            who={who}
            onChange={(next) => {
              // Another name or place is another order; the same ones are the same order again.
              setWho(next);
              setSendKey(newId());
              reset();
            }}
            onStart={() => {
              setStarted(true);
            }}
          />
        ) : (
          <>
            <h1>Order here</h1>
            <p className="self-order-who">
              <span>
                {who.name.trim()} · {placeName(who)}
              </span>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={send.isPending}
                onClick={() => {
                  setStarted(false);
                }}
              >
                Change
              </button>
            </p>
            <Composer
              key={person}
              categories={data.categories}
              photoBase={GUEST_API}
              cart={cart}
              onCartChange={change}
              onSend={() => {
                send.mutate();
              }}
              sending={send.isPending}
              sendLabel="Place order"
              disabled={!data.hours.open}
              flagged={shortLines(send.error)}
              error={send.isError ? send.error.message : null}
            />
          </>
        )}
      </main>
      {asking ? (
        <div className="self-order-asking" role="alert">
          <p>
            {sent
              ? 'This order number goes away in 30 seconds.'
              : 'Are you still there? This order is cleared in 30 seconds.'}
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setAsking(false);
            }}
          >
            {sent ? 'Keep it on the screen' : 'I am still here'}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function Welcome(props: {
  shopName: string;
  hours: Screen['hours'];
  locations: string[];
  who: Who;
  onChange: (who: Who) => void;
  onStart: () => void;
}) {
  const { who, onChange } = props;
  const [asked, setAsked] = useState(false);
  const locationId = useId();
  const nameBox = useRef<HTMLInputElement>(null);
  const phoneBox = useRef<HTMLInputElement>(null);
  const placeBox = useRef<HTMLSelectElement>(null);
  const errors = {
    name: who.name.trim() ? null : 'Enter your name',
    phone: /^03\d{9}$/.test(who.phone)
      ? null
      : 'Enter an 11-digit mobile number starting with 03, e.g. 03001234567',
    place: who.place ? null : 'Choose your location',
  };
  return (
    <form
      className="card stack self-order-welcome"
      noValidate
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        setAsked(true);
        // To the first thing that is missing.
        if (errors.name) nameBox.current?.focus();
        else if (errors.phone) phoneBox.current?.focus();
        else if (errors.place) placeBox.current?.focus();
        else props.onStart();
      }}
    >
      <h1>Welcome to {props.shopName}</h1>
      {props.hours.open ? null : (
        <p className="banner banner-warning" role="status">
          We are closed for orders now. Orders open again at {props.hours.opens}.
        </p>
      )}
      <Field
        label="Name"
        ref={nameBox}
        value={who.name}
        maxLength={60}
        autoComplete="off"
        error={asked ? errors.name : null}
        onChange={(e) => {
          onChange({ ...who, name: e.target.value });
        }}
      />
      <Field
        label="Mobile number"
        ref={phoneBox}
        hint="11 digits, starting with 03"
        type="tel"
        inputMode="numeric"
        placeholder="03001234567"
        value={who.phone}
        autoComplete="off"
        error={asked ? errors.phone : null}
        onChange={(e) => {
          onChange({ ...who, phone: e.target.value.replace(/\D/g, '').slice(0, 11) });
        }}
      />
      <div className="field">
        <label htmlFor={locationId}>Location</label>
        <select
          id={locationId}
          ref={placeBox}
          value={who.place}
          aria-invalid={asked && errors.place ? true : undefined}
          aria-describedby={asked && errors.place ? `${locationId}-error` : undefined}
          onChange={(e) => {
            onChange({ ...who, place: e.target.value });
          }}
        >
          <option value="" disabled>
            Choose your location
          </option>
          {props.locations.map((l) => (
            <option key={l} value={`at:${l}`}>
              {l}
            </option>
          ))}
          <option value={TAKEAWAY}>Takeaway</option>
        </select>
        {asked && errors.place ? (
          <span id={`${locationId}-error`} className="field-error" role="alert">
            {errors.place}
          </span>
        ) : null}
      </div>
      <button type="submit" className="btn btn-primary btn-lg" disabled={!props.hours.open}>
        Start order
      </button>
    </form>
  );
}
