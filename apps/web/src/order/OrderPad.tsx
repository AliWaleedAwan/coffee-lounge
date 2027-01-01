/**
 * Taking an order for one visit: the menu (search, codes, quick row), the cart and Send to
 * kitchen. Used on a table's screen and, beside the bill, on the counter screen (owner's
 * request, Dec 2026: order and bill on one screen, as on the old till). A staff round goes
 * straight to the kitchen; if stock is short nothing is saved, the short lines are flagged
 * and the cart is kept (AT-26). The Idempotency-Key lives as long as the intent: a retry
 * after a dropped connection sends the same key and cannot order twice.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { newId } from '../api/new-id.ts';
import { api, ApiError, messageOf } from '../api/client.ts';
import { useWritesAllowed } from '../connection/ConnectionBanner.tsx';
import { ScanToSell } from '../screens/session/ScanToSell.tsx';
import { roundBody, STAFF_QTY, type CartLine, type MenuCategory } from './cart.ts';
import { Composer } from './Composer.tsx';

export function OrderPad({
  sessionId,
  openSession,
  onSent,
  orderType,
  scanning,
  cartFirst = false,
}: {
  /** null: nothing is open yet; `openSession` opens it when the first order is sent. */
  sessionId: string | null;
  openSession?: () => Promise<string>;
  onSent?: (sessionId: string) => void;
  orderType: string;
  /** The counter PC's barcode scanner adds products (ScanToSell). */
  scanning: boolean;
  /** The counter's narrow column: the new items above the menu. */
  cartFirst?: boolean;
}) {
  const client = useQueryClient();
  const writes = useWritesAllowed();
  const menu = useQuery({
    queryKey: ['menu', 'staff', orderType],
    queryFn: ({ signal }) =>
      api<{ categories: MenuCategory[] }>(`/menu?orderType=${orderType}`, { signal }),
    meta: { topics: ['menu'] },
  });
  const [cart, setCart] = useState<CartLine[]>([]);
  const [flagged, setFlagged] = useState<number[]>([]);
  const key = useRef<string | null>(null);
  const send = useMutation({
    mutationFn: async () => {
      key.current ??= newId();
      const idempotencyKey = key.current;
      const id = sessionId ?? (await openSession?.());
      if (!id) throw new Error('No table is open for this order');
      await api<{ roundRef: string }>(`/sessions/${id}/rounds`, {
        method: 'POST',
        body: roundBody(cart),
        idempotencyKey,
      });
      return id;
    },
    onSuccess: (id) => {
      key.current = null;
      setCart([]);
      setFlagged([]);
      onSent?.(id);
    },
    onError: (error) => {
      // A definitive answer ends the intent; a lost connection keeps the key for the retry.
      if (error instanceof ApiError && error.status > 0) key.current = null;
      if (error instanceof ApiError && error.code === 'INSUFFICIENT_STOCK') {
        const shortages = (error.body['shortages'] ?? []) as { lineNos?: number[] }[];
        setFlagged(shortages.flatMap((s) => s.lineNos ?? []));
      }
    },
    onSettled: async (id) => {
      const sent = id ?? sessionId;
      if (sent) {
        await client.invalidateQueries({ queryKey: ['session', sent] });
        await client.invalidateQueries({ queryKey: ['bill', sent] });
      }
      await client.invalidateQueries({ queryKey: ['bills'] });
    },
  });
  const changeCart = (lines: CartLine[]) => {
    key.current = null; // a different order is a different intent
    setFlagged([]);
    setCart(lines);
  };
  if (menu.isError) {
    return (
      <div role="alert" className="banner banner-danger">
        {messageOf(menu.error)}
      </div>
    );
  }
  if (!menu.data) return null;
  return (
    <>
      {scanning ? (
        <ScanToSell categories={menu.data.categories} cart={cart} onCartChange={changeCart} />
      ) : null}
      <Composer
        categories={menu.data.categories}
        cart={cart}
        onCartChange={changeCart}
        onSend={() => {
          send.mutate();
        }}
        sending={send.isPending}
        sendLabel={cartFirst ? 'Add to bill (send to kitchen)' : 'Send to kitchen'}
        cartFirst={cartFirst}
        maxQty={STAFF_QTY}
        disabled={!writes}
        flagged={flagged}
        error={send.isError ? messageOf(send.error) : null}
      />
    </>
  );
}
