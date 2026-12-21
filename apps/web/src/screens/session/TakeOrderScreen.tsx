/**
 * Taking an order at a free table without opening it first (owner's request, Dec 2026). The
 * table opens by itself when the order is sent, so leaving this screen leaves nothing open.
 * If a guest or a colleague opened the table meanwhile, the order joins that visit.
 */
import { useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { api, ApiError, messageOf } from '../../api/client.ts';
import { Field, SelectField } from '../../components/Field.tsx';
import { locationOptions, useLocations } from '../../components/Locations.tsx';
import { Loading } from '../../components/Loading.tsx';
import { OrderPad } from '../../order/OrderPad.tsx';
import { useFloor } from '../floor/floor-api.ts';
import { useSignedIn } from '../Shell.tsx';

export function TakeOrderScreen() {
  const { tableId = '' } = useParams();
  const me = useSignedIn();
  const navigate = useNavigate();
  const floor = useFloor();
  const locations = useLocations();
  const [guests, setGuests] = useState('');
  const [location, setLocation] = useState<string | null>(null);
  // Set once this screen opens the table itself: the cart must then survive the floor's refresh.
  const [sending, setSending] = useState(false);
  const session = useRef<string | null>(null);
  const key = useRef<string | null>(null);
  const table = floor.data?.tables.find((t) => t.id === tableId);

  const openSession = async (): Promise<string> => {
    if (session.current) return session.current;
    if (!table) throw new Error('This table is not on the floor any more');
    setSending(true);
    key.current ??= crypto.randomUUID();
    try {
      const count = Number(guests);
      const opened = await api<{ id: string }>(`/tables/${table.id}/sessions`, {
        method: 'POST',
        body: Number.isInteger(count) && count >= 1 && count <= 50 ? { guestCount: count } : {},
        idempotencyKey: key.current,
      });
      session.current = opened.id;
    } catch (error) {
      const other = error instanceof ApiError ? error.body['sessionId'] : null;
      if (
        !(error instanceof ApiError && error.code === 'TABLE_OCCUPIED') ||
        typeof other !== 'string'
      )
        throw error;
      session.current = other;
    }
    if (location && location !== table.area)
      await api(`/sessions/${session.current}/location`, { method: 'PUT', body: { location } });
    return session.current;
  };

  if (table?.session && !sending) return <Navigate to={`/sessions/${table.session.id}`} replace />;
  return (
    <>
      <p>
        <Link to="/floor">← Floor</Link>
      </p>
      <h1>{table ? `${table.name} · new order` : 'New order'}</h1>
      {floor.isError ? (
        <div role="alert" className="banner banner-danger">
          {messageOf(floor.error)}
        </div>
      ) : null}
      {floor.isPending ? <Loading label="Loading the table" /> : null}
      {floor.data && !table ? <p className="muted">This table is not on the floor.</p> : null}
      {table && (table.state === 'blocked' || table.state === 'maintenance') ? (
        <p className="muted">This table takes no orders now.</p>
      ) : table ? (
        <>
          <div className="row">
            {locations.length > 0 ? (
              <SelectField
                label="Location"
                value={location ?? table.area ?? ''}
                options={locationOptions(locations, table.area, 'Choose…')}
                onChange={setLocation}
              />
            ) : null}
            <Field
              label="Guests (optional)"
              inputMode="numeric"
              maxLength={2}
              value={guests}
              onChange={(e) => {
                setGuests(e.target.value.replace(/\D/g, ''));
              }}
            />
          </div>
          <OrderPad
            sessionId={null}
            openSession={openSession}
            onSent={(id) => void navigate(`/sessions/${id}`, { replace: true })}
            orderType="dine_in"
            scanning={me.device.kind === 'reception'}
          />
        </>
      ) : null}
    </>
  );
}
