/**
 * After an order is paid only its payment method can change (owner, Jan 2027; D-13): how each
 * payment was really made, approved by another person on this device. Used on the cashier's
 * screen, for the order on it and for orders paid earlier.
 */
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, messageOf } from '../../api/client.ts';
import { Loading } from '../../components/Loading.tsx';
import { rupees } from '../../order/cart.ts';
import {
  CorrectionForm,
  methodName,
  type FoundBill,
  type RefundableBill,
} from './RefundsScreen.tsx';

export function PaymentMethods({ invoiceId }: { invoiceId: string }) {
  const bill = useQuery({
    queryKey: ['refunds', 'bill', invoiceId],
    queryFn: ({ signal }) => api<RefundableBill>(`/invoices/${invoiceId}/refunds`, { signal }),
    meta: { topics: ['cashier'] },
  });
  const [chosen, setChosen] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  if (bill.isPending) return <Loading label="Loading the payments" />;
  if (bill.isError) {
    return (
      <div role="alert" className="banner banner-danger">
        {messageOf(bill.error)}
      </div>
    );
  }
  // Money already given back fixes how the payment was made.
  const open = bill.data.payments.filter((p) => p.refunded === '0.00');
  const payment = open.find((p) => p.id === chosen) ?? (open.length === 1 ? open[0] : undefined);
  return (
    <div className="stack">
      {done ? (
        <div role="status" className="banner banner-success">
          {done}
        </div>
      ) : null}
      {open.length === 0 ? (
        <p className="muted">
          {bill.data.payments.length === 0
            ? 'No payment was taken for this order.'
            : 'Money was given back on this order, so its payment method can’t change.'}
        </p>
      ) : null}
      {open.length > 1 ? (
        <div className="row" role="group" aria-label="Payment">
          {open.map((p) => (
            <button
              key={p.id}
              type="button"
              className="btn btn-secondary"
              aria-pressed={payment?.id === p.id}
              onClick={() => {
                setDone(null);
                setChosen(p.id);
              }}
            >
              {methodName(p.method, p.provider)} {rupees(p.amount)}
            </button>
          ))}
        </div>
      ) : null}
      {payment && !done ? (
        <CorrectionForm
          key={`${payment.id}:${payment.method}:${payment.provider ?? ''}`}
          invoiceId={invoiceId}
          payment={payment}
          onDone={(message) => {
            setChosen(null);
            setDone(message);
          }}
        />
      ) : null}
    </div>
  );
}

/** Orders already paid, newest first: find one and change how it was paid. */
export function PaidOrders() {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<FoundBill | null>(null);
  const found = useQuery({
    queryKey: ['refunds', 'bills', q.trim()],
    queryFn: ({ signal }) =>
      api<{ bills: FoundBill[] }>(
        `/refunds/bills?${new URLSearchParams({ q: q.trim() }).toString()}`,
        { signal },
      ),
    meta: { topics: ['cashier'] },
    placeholderData: (previous) => previous,
  });
  if (open) {
    return (
      <>
        <div className="section-head">
          <h3>
            {open.invoiceNo} · {open.where} · {rupees(open.total)}
          </h3>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              setOpen(null);
            }}
          >
            Back to paid orders
          </button>
        </div>
        <PaymentMethods invoiceId={open.invoiceId} />
      </>
    );
  }
  return (
    <>
      <input
        className="pos-search"
        aria-label="Find a paid order by invoice, table or customer"
        placeholder="Find by invoice number, table or customer"
        maxLength={60}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
        }}
      />
      {found.isPending ? <Loading label="Loading paid orders" /> : null}
      {found.isError ? (
        <div role="alert" className="banner banner-danger">
          {messageOf(found.error)}
        </div>
      ) : null}
      <div className="pos-pending-list">
        <table className="data">
          <thead>
            <tr>
              <th scope="col">Invoice</th>
              <th scope="col">Order</th>
              <th scope="col">Date</th>
              <th scope="col" className="num">
                Total
              </th>
              <th scope="col">
                <span className="visually-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {(found.data?.bills ?? []).map((b) => (
              <tr key={b.invoiceId}>
                <td>{b.invoiceNo}</td>
                <td>{b.where}</td>
                <td>{b.businessDate}</td>
                <td className="num">{rupees(b.total)}</td>
                <td>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => {
                      setOpen(b);
                    }}
                  >
                    Change payment method<span className="visually-hidden"> of {b.invoiceNo}</span>
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {found.data?.bills.length === 0 ? <p className="muted">No paid orders.</p> : null}
      </div>
    </>
  );
}
