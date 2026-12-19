/**
 * One table's visit (API.md §5.4): its rounds and the waiter's composer. A staff round
 * goes straight to the kitchen; if stock is short nothing is saved, the short lines are
 * flagged and the cart is kept (AT-26). The Idempotency-Key lives as long as the intent:
 * a retry after a dropped connection sends the same key and cannot order twice.
 */
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { api, messageOf } from '../../api/client.ts';
import { permissionSet } from '../../auth/session.ts';
import { SessionLocation } from '../../components/Locations.tsx';
import { rupees } from '../../order/cart.ts';
import { OrderPad } from '../../order/OrderPad.tsx';
import { RoundList, type Round } from '../../order/RoundList.tsx';
import { useSignedIn } from '../Shell.tsx';
import { LineActions } from './LineActions.tsx';

interface SessionDetail {
  session: {
    id: string;
    sessionNo: string;
    orderType: string;
    status: string;
    tableName: string | null;
    location?: string | null;
    openedAt: string;
  };
  rounds: Round[];
  acceptedTotal: string;
}

export function SessionScreen() {
  const { sessionId = '' } = useParams();
  const me = useSignedIn();
  const permissions = permissionSet(me);
  const onCounter = me.device.kind === 'reception';
  const canBill = permissions.has('payments.collect') || permissions.has('invoices.lock');
  const detail = useQuery({
    queryKey: ['session', sessionId],
    queryFn: ({ signal }) => api<SessionDetail>(`/sessions/${sessionId}`, { signal }),
    meta: { topics: [`session:${sessionId}`] },
  });
  const s = detail.data?.session;
  return (
    <>
      <p className="row">
        {s?.orderType === 'delivery' ? (
          <Link to="/deliveries">← Deliveries</Link>
        ) : (
          <Link to="/floor">← Floor</Link>
        )}
        {canBill ? <Link to={`/counter?session=${sessionId}`}>Bill and payment →</Link> : null}
      </p>
      <h1>
        {s
          ? `${s.tableName ?? (s.orderType === 'delivery' ? 'Delivery' : 'Takeaway')} · ${s.sessionNo}`
          : 'Table'}
      </h1>
      {detail.isError ? (
        <div role="alert" className="banner banner-danger">
          {messageOf(detail.error)}
        </div>
      ) : null}
      {s && !['open', 'checkout_requested'].includes(s.status) ? (
        <div role="status" className="banner banner-info">
          This visit is {s.status.replace('_', ' ')}: no new orders.
        </div>
      ) : null}
      {s && ['open', 'checkout_requested'].includes(s.status) ? (
        <>
          {s.orderType !== 'delivery' && permissions.has('orders.create') ? (
            <SessionLocation sessionId={sessionId} location={s.location ?? null} />
          ) : null}
          <OrderPad sessionId={sessionId} orderType={s.orderType} scanning={onCounter} />
        </>
      ) : null}
      <section className="stack" aria-labelledby="rounds-heading">
        <div className="section-head">
          <h2 id="rounds-heading">Orders</h2>
          {detail.data ? (
            <strong>Accepted so far {rupees(detail.data.acceptedTotal)}</strong>
          ) : null}
        </div>
        <RoundList
          rounds={detail.data?.rounds ?? []}
          lineActions={(l) => <LineActions line={l} sessionId={sessionId} />}
        />
      </section>
    </>
  );
}
