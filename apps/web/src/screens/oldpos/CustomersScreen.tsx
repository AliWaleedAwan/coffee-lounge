/**
 * Customers (owner's request, Nov 2026): the people the old POS knew, by mobile number. Search
 * by any part of a name or a number; the delivery form fills in a known customer by itself.
 * Staff add new customers here too (owner's request, Dec 2026).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, messageOf } from '../../api/client.ts';
import { Field } from '../../components/Field.tsx';
import { Loading } from '../../components/Loading.tsx';

interface Customer {
  id: string;
  mobile: string;
  name: string | null;
  location: string | null;
  lastSeen: string | null;
  bills: number;
}

export function CustomersScreen() {
  const [q, setQ] = useState('');
  const term = q.trim();
  const customers = useQuery({
    queryKey: ['customers', term],
    queryFn: ({ signal }) =>
      api<{ items: Customer[]; total: number }>(
        `/customers${term ? `?q=${encodeURIComponent(term)}` : ''}`,
        { signal },
      ),
  });
  const items = customers.data?.items ?? [];
  return (
    <>
      <h1>Customers</h1>
      <NewCustomer />
      <section className="card stack" aria-labelledby="customers-head">
        <h2 id="customers-head" className="visually-hidden">
          Find a customer
        </h2>
        <Field
          label="Search by name or mobile"
          value={q}
          maxLength={60}
          autoComplete="off"
          onChange={(e) => {
            setQ(e.target.value);
          }}
        />
        {customers.isPending ? <Loading label="Loading customers" /> : null}
        {customers.isError ? (
          <div role="alert" className="banner banner-danger">
            {messageOf(customers.error)}
          </div>
        ) : null}
        {customers.data ? (
          <p className="muted">
            {customers.data.total === 0
              ? 'No customers yet. Add one above, or the owner brings them in from the old POS (Inventory, Import).'
              : `${String(customers.data.total)} ${customers.data.total === 1 ? 'customer' : 'customers'}${term ? `; ${String(items.length)} match` : ''}${items.length === 50 ? ' (the first 50 shown)' : ''}.`}
          </p>
        ) : null}
        {items.length > 0 ? (
          <table className="data">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Mobile</th>
                <th scope="col">Location</th>
                <th scope="col">Old bills</th>
                <th scope="col">Last seen</th>
              </tr>
            </thead>
            <tbody>
              {items.map((c) => (
                <tr key={c.id}>
                  <td>{c.name ?? '—'}</td>
                  <td>
                    <a href={`tel:${c.mobile}`}>{c.mobile}</a>
                  </td>
                  <td>{c.location ?? '—'}</td>
                  <td>{c.bills}</td>
                  <td>{c.lastSeen ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>
    </>
  );
}

/** One new customer: mobile and name, the location if known. */
function NewCustomer() {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ mobile: '', name: '', location: '' });
  const [saved, setSaved] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () =>
      api<{ id: string; mobile: string }>('/customers', {
        method: 'POST',
        body: {
          mobile: form.mobile,
          name: form.name.trim(),
          ...(form.location.trim() ? { location: form.location.trim() } : {}),
        },
      }),
    onSuccess: (r) => {
      setSaved(`Saved ${form.name.trim()} (${r.mobile}).`);
      setForm({ mobile: '', name: '', location: '' });
      void client.invalidateQueries({ queryKey: ['customers'] });
    },
  });
  const ok = form.mobile.replace(/\D/g, '').length >= 7 && form.name.trim().length > 0;
  if (!open)
    return (
      <div className="stack">
        <div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setOpen(true);
              setSaved(null);
            }}
          >
            New customer
          </button>
        </div>
        {saved ? (
          <p role="status" className="muted">
            {saved}
          </p>
        ) : null}
      </div>
    );
  return (
    <form
      className="card stack"
      aria-label="New customer"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (ok && !add.isPending)
          add.mutate(undefined, {
            onSuccess: () => {
              setOpen(false);
            },
          });
      }}
    >
      <h2>New customer</h2>
      <div className="row">
        <Field
          label="Mobile"
          inputMode="tel"
          autoComplete="off"
          maxLength={20}
          placeholder="03001234567"
          value={form.mobile}
          onChange={(e) => {
            setForm({ ...form, mobile: e.target.value });
          }}
        />
        <Field
          label="Name"
          autoComplete="off"
          maxLength={60}
          value={form.name}
          onChange={(e) => {
            setForm({ ...form, name: e.target.value });
          }}
        />
      </div>
      <Field
        label="Location (optional)"
        autoComplete="off"
        maxLength={300}
        hint="The delivery address, so the delivery form fills it in."
        value={form.location}
        onChange={(e) => {
          setForm({ ...form, location: e.target.value });
        }}
      />
      {add.isError ? (
        <div role="alert" className="banner banner-danger">
          {messageOf(add.error)}
        </div>
      ) : null}
      <div className="row">
        <button type="submit" className="btn btn-primary" disabled={!ok || add.isPending}>
          {add.isPending ? 'Saving…' : 'Save customer'}
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            setOpen(false);
            add.reset();
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
