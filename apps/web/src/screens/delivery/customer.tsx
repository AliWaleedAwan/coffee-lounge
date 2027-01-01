/**
 * Who a delivery is for and where it goes: shared by the cashier's screen and Deliveries. The
 * places come from Settings → Delivery locations (owner's list, Jan 2027); another place can
 * always be typed.
 */
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/client.ts';
import { Field, SelectField } from '../../components/Field.tsx';

/** The customer behind a mobile number, from the old POS (owner's request, Nov 2026). */
export async function knownCustomer(mobile: string) {
  if (mobile.replace(/\D/g, '').length < 10) return null;
  try {
    const res = await api<{ customer: { name: string | null; location: string | null } | null }>(
      `/customers/lookup?mobile=${encodeURIComponent(mobile)}`,
    );
    return res.customer;
  } catch {
    return null; // a look-up that fails only means typing it in
  }
}

const OTHER = '\u0000other';

/** The delivery location: a drop-down of the shop's places, or another one typed in. */
export function DeliveryLocationField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const places = useQuery({
    queryKey: ['delivery-locations'],
    queryFn: ({ signal }) => api<{ items: string[] }>('/delivery-locations', { signal }),
    meta: { topics: ['menu'] },
  });
  const names = places.data?.items ?? [];
  const [typing, setTyping] = useState(false);
  const other = typing || (value !== '' && !names.includes(value));
  return (
    <>
      <SelectField
        label="Delivery location"
        value={other ? OTHER : value}
        options={[
          { value: '', label: 'Choose the location' },
          ...names.map((n) => ({ value: n, label: n })),
          { value: OTHER, label: 'Another place…' },
        ]}
        onChange={(v) => {
          setTyping(v === OTHER);
          onChange(v === OTHER ? '' : v);
        }}
      />
      {other ? (
        <Field
          label="Address"
          maxLength={300}
          value={value}
          onChange={(e) => {
            setTyping(true);
            onChange(e.target.value);
          }}
        />
      ) : null}
    </>
  );
}
