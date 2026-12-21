/**
 * Connecting a phone or tablet in three steps (owner's request, Dec 2026: "very simplified,
 * no complexities"). Step 1 is a Wi-Fi QR code: the phone's camera joins the shop Wi-Fi by
 * scanning it, no typing. The Wi-Fi name and password stay in this PC's browser only; they are
 * never sent to the server. Steps 2 and 3 are the device code's own QR (below) and the two taps
 * on the phone.
 */
import { Field } from '../../components/Field.tsx';
import { useState } from 'react';
import { QrCode } from '../floor/qr.tsx';

const WIFI_KEY = 'cl.shop-wifi';

interface Wifi {
  ssid: string;
  password: string;
  open: boolean;
}

function loadWifi(): Wifi {
  try {
    const w = JSON.parse(localStorage.getItem(WIFI_KEY) ?? 'null') as Partial<Wifi> | null;
    return {
      ssid: typeof w?.ssid === 'string' ? w.ssid : '',
      password: typeof w?.password === 'string' ? w.password : '',
      open: w?.open === true,
    };
  } catch {
    return { ssid: '', password: '', open: false };
  }
}

/** The standard Wi-Fi QR text (read by iPhone and Android cameras); \ ; , : " are escaped. */
export function wifiQrText(w: Wifi): string {
  const esc = (s: string) => s.replace(/([\\;,:"])/g, '\\$1');
  return w.open
    ? `WIFI:T:nopass;S:${esc(w.ssid)};;`
    : `WIFI:T:WPA;S:${esc(w.ssid)};P:${esc(w.password)};;`;
}

const VIDEO = {
  wifi: 'https://www.youtube.com/results?search_query=scan+wifi+qr+code+with+phone+camera',
  android: 'https://www.youtube.com/results?search_query=android+install+CA+certificate+from+file',
  iphone:
    'https://www.youtube.com/results?search_query=iphone+install+and+trust+certificate+profile',
};

export function ConnectGuide() {
  const [wifi, setWifi] = useState<Wifi>(loadWifi);
  const [editing, setEditing] = useState(() => loadWifi().ssid === '');
  const ready = wifi.ssid.trim() !== '' && (wifi.open || wifi.password.length >= 8);
  const save = (next: Wifi) => {
    setWifi(next);
    try {
      localStorage.setItem(WIFI_KEY, JSON.stringify(next));
    } catch {
      // shown for now; asked again next time
    }
  };
  return (
    <section className="card stack connect-guide" aria-labelledby="connect-head">
      <h2 id="connect-head">Connect a phone or tablet: 3 steps</h2>
      <ol className="connect-steps">
        <li>
          <strong>Join the shop Wi-Fi.</strong> Open the phone&apos;s camera and point it at this
          code, then tap &quot;Join&quot;. (Or join the Wi-Fi in the phone&apos;s settings.)
          {ready && !editing ? (
            <div className="setup-qr">
              <QrCode text={wifiQrText(wifi)} label={`QR code to join the Wi-Fi ${wifi.ssid}`} />
              <p>
                Wi-Fi: <strong>{wifi.ssid}</strong>
                <br />
                <button
                  type="button"
                  className="btn btn-ghost btn-inline"
                  onClick={() => {
                    setEditing(true);
                  }}
                >
                  Change the Wi-Fi
                </button>
              </p>
            </div>
          ) : (
            <div className="stack">
              <p className="muted">
                Enter the shop Wi-Fi once. It is kept on this PC only, to draw the code.
              </p>
              <div className="row">
                <Field
                  label="Wi-Fi name"
                  value={wifi.ssid}
                  maxLength={32}
                  autoComplete="off"
                  onChange={(e) => {
                    setWifi({ ...wifi, ssid: e.target.value });
                  }}
                />
                <Field
                  label="Wi-Fi password"
                  type="password"
                  value={wifi.password}
                  maxLength={63}
                  autoComplete="off"
                  disabled={wifi.open}
                  onChange={(e) => {
                    setWifi({ ...wifi, password: e.target.value });
                  }}
                />
              </div>
              <label className="row">
                <input
                  type="checkbox"
                  checked={wifi.open}
                  onChange={(e) => {
                    setWifi({ ...wifi, open: e.target.checked });
                  }}
                />
                This Wi-Fi has no password
              </label>
              <div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={!ready}
                  onClick={() => {
                    save({ ...wifi, ssid: wifi.ssid.trim() });
                    setEditing(false);
                  }}
                >
                  Show the Wi-Fi code
                </button>
              </div>
            </div>
          )}
        </li>
        <li>
          <strong>Make a code for the phone</strong> below: give it a name (like &quot;Waiter phone
          1&quot;) and press <em>Create code</em>. A second QR code appears.
        </li>
        <li>
          <strong>Scan that code with the phone&apos;s camera</strong> and tap the two buttons on
          the page that opens: <em>Download the certificate</em> (only the first time on each phone)
          and <em>Open the staff app</em>. Done: the waiter taps their name and starts.
        </li>
      </ol>
      <p className="muted">
        Help videos:{' '}
        <a href={VIDEO.wifi} target="_blank" rel="noreferrer">
          joining Wi-Fi by QR
        </a>
        {' · '}
        <a href={VIDEO.android} target="_blank" rel="noreferrer">
          certificate on Android
        </a>
        {' · '}
        <a href={VIDEO.iphone} target="_blank" rel="noreferrer">
          certificate on iPhone
        </a>
        . The phone must be on the same Wi-Fi as this PC; mobile data does not reach the shop.
      </p>
    </section>
  );
}
