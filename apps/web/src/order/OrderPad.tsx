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
import { api, ApiError, messageOf } from '../api/client.ts';
import { useWritesAllowed } from '../connection/ConnectionBanner.tsx';
import { ScanToSell } from '../screens/session/ScanToSell.tsx';
import { roundBody, type CartLine, type MenuCategory } from './cart.ts';
import { Composer } from './Composer.tsx';

export function OrderPad({
  sessionId,
  orderType,
  scanning,
  cartFirst = false,
}: {
  sessionId: string;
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
    mutationFn: () => {
      key.current ??= crypto.randomUUID();
      return api<{ roundRef: string }>(`/sessions/${sessionId}/rounds`, {
        method: 'POST',
        body: roundBody(cart),
        idempotencyKey: key.current,
      });
    },
    onSuccess: () => {
      key.current = null;
      setCart([]);
      setFlagged([]);
    },
    onError: (error) => {
      // A definitive answer ends the intent; a lost connection keeps the key for the retry.
      if (error instanceof ApiError && error.status > 0) key.current = null;
      if (error instanceof ApiError && error.code === 'INSUFFICIENT_STOCK') {
        const shortages = (error.body['shortages'] ?? []) as { lineNos?: number[] }[];
        setFlagged(shortages.flatMap((s) => s.lineNos ?? []));
      }
    },
    onSettled: async () => {
      await client.invalidateQueries({ queryKey: ['session', sessionId] });
      await client.invalidateQueries({ queryKey: ['bill', sessionId] });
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
        disabled={!writes}
        flagged={flagged}
        error={send.isError ? messageOf(send.error) : null}
      />
    </>
  );
}
