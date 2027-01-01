/** Devices (API.md §5: devices.manage): one-time registration codes, list, revoke. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { QrCode } from './floor/qr.tsx';
import { ConnectGuide } from './devices/ConnectGuide.tsx';
import { useState, type SubmitEvent } from 'react';
import { api, messageOf } from '../api/client.ts';
import type { DeviceInfo } from '../auth/session.ts';
import { Field, SelectField } from '../components/Field.tsx';
import { useWritesAllowed } from '../connection/ConnectionBanner.tsx';
import { useSignedIn } from './Shell.tsx';
import { clockFormat } from '../branding/clock.ts';

interface ListedDevice extends DeviceInfo {
  lastSeenAt: string | null;
}

const KIND_OPTIONS = [
  { value: 'waiter', label: 'Waiter tablet or phone' },
  { value: 'reception', label: 'Counter PC' },
  { value: 'manager', label: 'Manager device' },
  { value: 'inventory', label: 'Inventory device' },
  { value: 'kitchen', label: 'Kitchen device' },
] as const;

const OWNERSHIP_OPTIONS = [
  { value: 'shop', label: 'Shop device' },
  { value: 'personal', label: 'Personal phone' },
] as const;

const KIND_LABEL = Object.fromEntries(KIND_OPTIONS.map((o) => [o.value, o.label]));
const time = clockFormat({
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

/** The addresses to type or scan on a phone (owner's request, Jan 2027). */
function ShopAddresses() {
  const addresses = useQuery({
    queryKey: ['devices', 'addresses'],
    queryFn: ({ signal }) =>
      api<{ order: string | null; staff: string | null }>('/devices/addresses', { signal }),
    meta: { topics: [] },
  });
  const a = addresses.data;
  return (
    <section className="card stack" aria-labelledby="addresses-head">
      <h2 id="addresses-head">Open the app on a phone</h2>
      {addresses.isError ? (
        <div role="alert" className="banner banner-danger">
          {messageOf(addresses.error)}
        </div>
      ) : null}
      {a && (!a.order || !a.staff) ? (
        <p className="banner banner-warning">
          This PC has no network address. Connect it to the shop Wi-Fi or router, then open this
          page again.
        </p>
      ) : null}
      {a?.order && a.staff ? (
        <div className="row">
          <div className="setup-qr">
            <QrCode text={a.order} label="QR code to open the order page" />
            <p>
              <strong>To order</strong>: anyone, no login
              <br />
              <span className="address">{a.order}</span>
            </p>
          </div>
          <div className="setup-qr">
            <QrCode text={a.staff} label="QR code to open the staff app" />
            <p>
              <strong>Staff app</strong>: after the 3 steps below
              <br />
              <span className="address">{a.staff}</span>
            </p>
          </div>
        </div>
      ) : null}
      <details>
        <summary>The phone says “This site can’t be reached”</summary>
        <ol>
          <li>Join the phone to the same Wi-Fi as this PC, and switch its mobile data off.</li>
          <li>Keep this PC on and awake, with Coffee Lounge running.</li>
          <li>
            Type the order address above, with <strong>http://</strong> in front, in the
            phone&apos;s browser.
          </li>
          <li>
            Still nothing: on this PC open Windows Settings → Network &amp; internet → the Wi-Fi or
            Ethernet → choose <strong>Private network</strong>.
          </li>
          <li>
            Still nothing: a guest Wi-Fi often keeps phones away from the PC. Use the router&apos;s
            main Wi-Fi, or switch off “AP isolation” on the router.
          </li>
          <li>
            The address here can change when the router restarts. Ask whoever set up the router to
            give this PC a fixed address.
          </li>
        </ol>
      </details>
    </section>
  );
}

export function DevicesScreen() {
  const client = useQueryClient();
  const me = useSignedIn();
  const writes = useWritesAllowed();
  const devices = useQuery({
    queryKey: ['devices'],
    queryFn: ({ signal }) => api<{ items: ListedDevice[] }>('/devices', { signal }),
  });

  const [deviceName, setDeviceName] = useState('');
  const [kind, setKind] = useState<string>('waiter');
  const [ownership, setOwnership] = useState<string>('shop');
  const createCode = useMutation({
    mutationFn: () =>
      api<{ code: string; expiresAt: string; setupUrl?: string }>('/devices/registration-codes', {
        method: 'POST',
        body: { deviceName: deviceName.trim(), kind, ownership },
      }),
  });
  const submit = (event: SubmitEvent): void => {
    event.preventDefault();
    if (deviceName.trim() && writes && !createCode.isPending) createCode.mutate();
  };

  const [confirming, setConfirming] = useState<string | null>(null);
  const revoke = useMutation({
    mutationFn: (id: string) => api<DeviceInfo>(`/devices/${id}/revoke`, { method: 'POST' }),
    onSettled: () => {
      setConfirming(null);
      void client.invalidateQueries({ queryKey: ['devices'] });
    },
  });

  return (
    <>
      <h1>Devices</h1>
      <ShopAddresses />
      <ConnectGuide />
      <section className="card stack" aria-labelledby="new-code">
        <h2 id="new-code">Step 2: make a code for the new device</h2>
        <p className="muted">
          The code works once, for 10 minutes. Scan its QR code with the phone, or type the code in
          the app on the device.
        </p>
        <form className="stack" onSubmit={submit} noValidate>
          <Field
            label="Device name"
            placeholder="e.g. Tablet 2"
            maxLength={60}
            value={deviceName}
            onChange={(e) => {
              setDeviceName(e.target.value);
            }}
          />
          <SelectField label="Kind" value={kind} options={KIND_OPTIONS} onChange={setKind} />
          <SelectField
            label="Owned by"
            value={ownership}
            options={OWNERSHIP_OPTIONS}
            onChange={setOwnership}
          />
          {createCode.isError ? (
            <div role="alert" className="banner banner-danger">
              {messageOf(createCode.error)}
            </div>
          ) : null}
          <div>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={!deviceName.trim() || !writes || createCode.isPending}
            >
              {createCode.isPending ? 'Creating…' : 'Create code'}
            </button>
          </div>
        </form>
        {createCode.data ? (
          <div className="banner banner-success" role="status">
            <p>Registration code</p>
            <p className="code-display" data-testid="registration-code">
              {createCode.data.code}
            </p>
            <p>Valid until {time.format(new Date(createCode.data.expiresAt))}, once.</p>
            {createCode.data.setupUrl ? (
              <div className="setup-qr">
                <QrCode text={createCode.data.setupUrl} label="QR code to set up the phone" />
                <p>
                  <strong>Step 3:</strong> with the phone on the shop Wi-Fi, scan this with its
                  camera and tap the two buttons on the page that opens.
                </p>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      <section className="stack" aria-labelledby="device-list">
        <h2 id="device-list">Registered devices</h2>
        {devices.isError ? (
          <div role="alert" className="banner banner-danger">
            {messageOf(devices.error)}
          </div>
        ) : null}
        {revoke.isError ? (
          <div role="alert" className="banner banner-danger">
            {messageOf(revoke.error)}
          </div>
        ) : null}
        <table className="data">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Kind</th>
              <th scope="col">Status</th>
              <th scope="col">Last seen</th>
              <th scope="col">
                <span className="visually-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {(devices.data?.items ?? []).map((d) => (
              <tr key={d.id}>
                <td>
                  {d.name}
                  {d.id === me.device.id ? <span className="muted"> (this device)</span> : null}
                </td>
                <td>
                  {KIND_LABEL[d.kind] ?? d.kind}
                  {d.ownership === 'personal' ? ' · personal' : ''}
                </td>
                <td>
                  <span className={d.status === 'active' ? 'chip chip-ok' : 'chip chip-danger'}>
                    {d.status === 'active' ? 'Active' : 'Revoked'}
                  </span>
                </td>
                <td>{d.lastSeenAt ? time.format(new Date(d.lastSeenAt)) : 'Never'}</td>
                <td>
                  {d.status === 'active' && d.id !== me.device.id ? (
                    confirming === d.id ? (
                      <button
                        type="button"
                        className="btn btn-danger"
                        disabled={!writes || revoke.isPending}
                        onClick={() => {
                          revoke.mutate(d.id);
                        }}
                      >
                        Confirm: revoke {d.name}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-ghost"
                        disabled={!writes}
                        onClick={() => {
                          setConfirming(d.id);
                        }}
                      >
                        Revoke
                      </button>
                    )
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
