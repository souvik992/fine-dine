// Settings › Payment machines (admin): Paytm and Pine Labs card machines that Settle can send Card and UPI to, and
// the daily match of every machine payment with its bill.
import { Cable, CheckCircle2, CircleAlert, Pencil, Plus, Trash2, Wifi } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { loadMachines, message, rupees, type Connection, type Host, type Machine, type MatchRow, type Provider } from './api.js';
import { ProviderLogo } from './logos.js';
import { Modal } from './Modal.js';

const CONNECTION: Record<Connection, { label: string; hint: string }> = {
  cloud: { label: 'Wireless (internet)', hint: 'DinePOS sends the amount over the internet; the machine shows it. Needs internet at the main PC.' },
  wired: { label: 'Wired (USB or LAN cable)', hint: 'The machine is connected to the main PC (where the DinePOS server runs). Works without internet.' },
};
const PROVIDERS: Array<{ id: Provider; name: string }> = [
  { id: 'paytm', name: 'Paytm' },
  { id: 'pinelabs', name: 'Pine Labs' },
];

type Field = { key: string; label: string; hint?: string; placeholder?: string; number?: boolean };
/** What each machine needs (the same rules are checked by the server). */
const FIELDS: Record<string, Field[]> = {
  'paytm/cloud': [
    { key: 'mid', label: 'Paytm merchant ID (MID)', placeholder: 'From Paytm' },
    { key: 'tid', label: 'Terminal ID (TID)', hint: 'The 8-digit ID of this machine', placeholder: '12345678' },
    { key: 'channelId', label: 'Channel ID', hint: 'Given by Paytm for billing software' },
  ],
  'paytm/wired': [
    { key: 'mid', label: 'Paytm merchant ID (MID)', placeholder: 'From Paytm' },
    { key: 'libFolder', label: 'Folder with Paytm’s library (on the main PC)', hint: 'Download Paytm’s wired library (Paytm_EDC on GitHub: wired / netV4.0) into a folder on the main PC and enter it here.', placeholder: 'C:\\PaytmEDC' },
  ],
  'pinelabs/cloud': [
    { key: 'merchantId', label: 'Pine Labs merchant ID', placeholder: '1234' },
    { key: 'storeId', label: 'Store ID', placeholder: '61607' },
    { key: 'clientId', label: 'Client ID (this machine)', hint: 'Needed when one counter uses one machine' },
  ],
  'pinelabs/wired': [
    { key: 'host', label: 'PC running the Pine Labs PAD Controller', hint: 'Install Pine Labs’ PAD Controller and connect the machine to it (USB, serial or LAN cable). 127.0.0.1 = the main PC.', placeholder: '127.0.0.1' },
    { key: 'port', label: 'Port', placeholder: '8082', number: true },
  ],
};

function Label({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="edc:flex edc:flex-col edc:gap-1">
      <span className="edc:text-sm edc:font-semibold">{label}</span>
      {children}
      {hint ? <span className="edc:text-xs edc:text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

export function Settings({ host }: { host: Host }) {
  const [list, setList] = useState<Machine[] | null>(null);
  const [editing, setEditing] = useState<Machine | 'new' | null>(null);
  const [checks, setChecks] = useState<Record<string, { ok: boolean; message: string } | 'busy'>>({});
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const load = useCallback(async () => {
    try {
      setList(await host.api.get<Machine[]>('/machines'));
    } catch (e) {
      setNote({ text: message(e), error: true });
    }
    void loadMachines(host); // the Settle box's list too
  }, [host]);
  useEffect(() => {
    void load();
  }, [load]);
  const check = async (m: Machine) => {
    setChecks((c) => ({ ...c, [m.id]: 'busy' }));
    try {
      const r = await host.api.post<{ ok: boolean; message: string }>(`/machines/${m.id}/check`);
      setChecks((c) => ({ ...c, [m.id]: r }));
    } catch (e) {
      setChecks((c) => ({ ...c, [m.id]: { ok: false, message: message(e) } }));
    }
  };
  const remove = async (m: Machine) => {
    if (!window.confirm(`Remove ${m.name}? Its past payments stay in the daily match.`)) return;
    try {
      await host.api.command('EdcRemoveMachine', { machineId: m.id });
      setNote({ text: `${m.name} removed.` });
      await load();
    } catch (e) {
      setNote({ text: message(e), error: true });
    }
  };

  return (
    <div className="edc:max-w-3xl">
      <h2 className="edc:font-display edc:text-2xl edc:font-semibold">Payment machines</h2>
      <p className="edc:mb-4 edc:mt-1 edc:text-sm edc:text-muted-foreground">
        Card machines (EDC) from Paytm or Pine Labs. In Settle, a Card or UPI payment can be sent to the machine; the bill is settled only when the machine approves, with its approval code. Your Paytm or Pine Labs account gives you the details (merchant ID, terminal ID and key).
      </p>
      {note ? (
        <p role={note.error ? 'alert' : 'status'} className={`edc:mb-3 edc:text-sm edc:font-semibold ${note.error ? 'edc:text-danger' : 'edc:text-ok'}`}>
          {note.text}
        </p>
      ) : null}
      <div className="edc:mb-4">
        <button className="btn btn-primary" onClick={() => setEditing('new')}>
          <Plus className="edc:h-4 edc:w-4" /> Add a machine
        </button>
      </div>
      {list === null ? (
        <p className="edc:text-sm edc:text-muted-foreground">Loading…</p>
      ) : list.length === 0 ? (
        <p className="edc:rounded-xl edc:border edc:border-border edc:bg-card edc:p-4 edc:text-sm edc:text-muted-foreground">No machine yet. Card and UPI payments are entered by hand in Settle, as before.</p>
      ) : (
        <ul className="edc:space-y-3">
          {list.map((m) => {
            const c = checks[m.id];
            return (
              <li key={m.id} className={`edc:rounded-xl edc:border edc:border-border edc:bg-card edc:p-4 ${m.active ? '' : 'edc:opacity-60'}`} data-edc-machine={m.name}>
                <div className="edc:flex edc:flex-wrap edc:items-center edc:gap-3">
                  <span className="edc:flex edc:h-10 edc:w-24 edc:shrink-0 edc:items-center edc:justify-center edc:rounded-lg edc:border edc:border-border edc:bg-white edc:px-2">
                    <ProviderLogo provider={m.provider} className="edc:h-6 edc:w-full" />
                  </span>
                  <div className="edc:min-w-48 edc:flex-1">
                    <p className="edc:font-semibold">
                      {m.name}
                      {m.isDefault ? <span className="edc:ml-2 edc:rounded-full edc:bg-secondary edc:px-2 edc:py-0.5 edc:text-xs">Default</span> : null}
                      {!m.active ? <span className="edc:ml-2 edc:text-xs edc:text-muted-foreground">(switched off)</span> : null}
                    </p>
                    <p className="edc:flex edc:items-center edc:gap-1.5 edc:text-xs edc:text-muted-foreground">
                      {m.connection === 'cloud' ? <Wifi className="edc:h-3.5 edc:w-3.5" /> : <Cable className="edc:h-3.5 edc:w-3.5" />}
                      {CONNECTION[m.connection].label} · {m.modes.map((x) => (x === 'UPI' ? 'UPI' : 'Card')).join(' and ')}
                      {m.config.env === 'test' ? ' · TEST server' : ''}
                    </p>
                  </div>
                  <button className="btn edc:h-9" disabled={c === 'busy'} onClick={() => void check(m)}>
                    {c === 'busy' ? 'Testing…' : 'Test'}
                  </button>
                  <button className="btn edc:h-9 edc:w-9 edc:px-0" onClick={() => setEditing(m)} aria-label={`Edit ${m.name}`}>
                    <Pencil className="edc:h-4 edc:w-4" />
                  </button>
                  <button className="btn edc:h-9 edc:w-9 edc:px-0 edc:text-danger" onClick={() => void remove(m)} aria-label={`Remove ${m.name}`}>
                    <Trash2 className="edc:h-4 edc:w-4" />
                  </button>
                </div>
                {c && c !== 'busy' ? (
                  <p role="status" className={`edc:mt-2 edc:flex edc:items-start edc:gap-1.5 edc:text-sm ${c.ok ? 'edc:text-ok' : 'edc:text-danger'}`}>
                    {c.ok ? <CheckCircle2 className="edc:mt-0.5 edc:h-4 edc:w-4 edc:shrink-0" /> : <CircleAlert className="edc:mt-0.5 edc:h-4 edc:w-4 edc:shrink-0" />}
                    {c.message}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <DailyMatch host={host} />
      {editing ? (
        <MachineDialog
          host={host}
          machine={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async (name) => {
            setEditing(null);
            setNote({ text: `${name} saved. Use Test to check the connection.` });
            await load();
          }}
        />
      ) : null}
    </div>
  );
}

function MachineDialog({ host, machine, onClose, onSaved }: { host: Host; machine: Machine | null; onClose: () => void; onSaved: (name: string) => Promise<void> }) {
  const [provider, setProvider] = useState<Provider>(machine?.provider ?? 'paytm');
  const [connection, setConnection] = useState<Connection>(machine?.connection ?? 'cloud');
  const [name, setName] = useState(machine?.name ?? '');
  const [modes, setModes] = useState<Array<'CARD' | 'UPI'>>(machine?.modes ?? ['CARD', 'UPI']);
  const [cfg, setCfg] = useState<Record<string, string>>(Object.fromEntries(Object.entries(machine?.config ?? { env: 'test', host: '127.0.0.1', port: 8082, baud: 115200 }).map(([k, v]) => [k, String(v)])));
  const [secret, setSecret] = useState('');
  const [isDefault, setIsDefault] = useState(machine?.isDefault ?? true);
  const [active, setActive] = useState(machine?.active ?? true);
  const [ports, setPorts] = useState<Array<{ port: string; name: string }> | null>(null);
  const [portNote, setPortNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const kind = `${provider}/${connection}`;
  const set = (k: string, v: string) => setCfg((c) => ({ ...c, [k]: v }));
  const paytmUsb = provider === 'paytm' && connection === 'wired';
  const pineCable = provider === 'pinelabs' && connection === 'wired';
  useEffect(() => {
    if (!paytmUsb || ports !== null) return;
    host.api.get<{ ports: Array<{ port: string; name: string }>; note?: string }>('/serial-ports').then(
      (r) => {
        setPorts(r.ports);
        setPortNote(r.note ?? '');
      },
      () => setPorts([]),
    );
  }, [host, paytmUsb, ports]);

  const save = async () => {
    setError('');
    if (!name.trim()) return setError('Name the machine, for example "Counter Paytm".');
    const fields = [...(FIELDS[kind] ?? []).map((f) => f.key), ...(connection === 'cloud' ? ['env', 'liveUrl'] : []), ...(paytmUsb ? ['comPort', 'baud'] : [])];
    const config: Record<string, string | number> = {};
    for (const k of fields) {
      const v = (cfg[k] ?? '').trim();
      if (v) config[k] = k === 'port' || k === 'baud' ? Number(v) : v;
    }
    setBusy(true);
    try {
      await host.api.command('EdcSaveMachine', { id: machine?.id ?? null, name: name.trim(), provider, connection, modes: pineCable ? ['CARD'] : modes, config, secret: secret.trim() || null, isDefault, active });
      await onSaved(name.trim());
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={machine ? `Change ${machine.name}` : 'Add a payment machine'} onClose={onClose} wide>
      <div className="edc:space-y-4 edc:text-sm">
        <div>
          <span className="edc:mb-1 edc:block edc:font-semibold">Company</span>
          <div className="edc:flex edc:gap-2" role="radiogroup" aria-label="Company">
            {PROVIDERS.map((p) => (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={provider === p.id}
                aria-label={p.name}
                className={`edc:flex edc:h-14 edc:flex-1 edc:items-center edc:justify-center edc:rounded-xl edc:border-2 edc:bg-white edc:px-3 ${provider === p.id ? 'edc:border-primary' : 'edc:border-border'}`}
                onClick={() => setProvider(p.id)}
              >
                <ProviderLogo provider={p.id} className="edc:h-7 edc:max-w-full" />
              </button>
            ))}
          </div>
        </div>
        <div>
          <span className="edc:mb-1 edc:block edc:font-semibold">Connection</span>
          <div className="edc:grid edc:gap-2 edc:sm:grid-cols-2" role="radiogroup" aria-label="Connection">
            {(['cloud', 'wired'] as const).map((c) => (
              <button key={c} type="button" role="radio" aria-checked={connection === c} className={`edc:rounded-xl edc:border-2 edc:p-3 edc:text-left ${connection === c ? 'edc:border-primary' : 'edc:border-border'} edc:bg-card`} onClick={() => setConnection(c)}>
                <span className="edc:flex edc:items-center edc:gap-2 edc:font-semibold">
                  {c === 'cloud' ? <Wifi className="edc:h-4 edc:w-4" /> : <Cable className="edc:h-4 edc:w-4" />}
                  {CONNECTION[c].label}
                </span>
                <span className="edc:mt-0.5 edc:block edc:text-xs edc:text-muted-foreground">{c === 'wired' && provider === 'paytm' ? 'Paytm by USB cable: the machine plugs into the main PC, which must be a Windows PC.' : CONNECTION[c].hint}</span>
              </button>
            ))}
          </div>
        </div>
        <Label label="Name">
          <input className="input" maxLength={40} placeholder={`Counter ${provider === 'paytm' ? 'Paytm' : 'Pine Labs'}`} value={name} onChange={(e) => setName(e.target.value)} aria-label="Name" />
        </Label>
        {paytmUsb ? (
          <div className="edc:grid edc:gap-3 edc:sm:grid-cols-2">
            <Label label="USB / COM port" hint={portNote || 'Plug the machine into the main PC with its USB cable; it appears as a COM port.'}>
              <select className="input" value={cfg.comPort ?? ''} onChange={(e) => set('comPort', e.target.value)} aria-label="COM port">
                <option value="">{ports === null ? 'Looking for ports…' : 'Choose the port'}</option>
                {(ports ?? []).map((p) => (
                  <option key={p.port} value={p.port}>
                    {p.port}
                    {p.name ? ` · ${p.name}` : ''}
                  </option>
                ))}
                {cfg.comPort && !(ports ?? []).some((p) => p.port === cfg.comPort) ? <option value={cfg.comPort}>{cfg.comPort}</option> : null}
              </select>
            </Label>
            <Label label="Speed (baud)">
              <select className="input" value={cfg.baud ?? '115200'} onChange={(e) => set('baud', e.target.value)} aria-label="Speed">
                {[115200, 57600, 38400, 19200, 9600].map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </Label>
          </div>
        ) : null}
        {(FIELDS[kind] ?? []).map((f) => (
          <Label key={f.key} label={f.label} hint={f.hint}>
            <input className="input" inputMode={f.number ? 'numeric' : undefined} placeholder={f.placeholder} value={cfg[f.key] ?? ''} onChange={(e) => set(f.key, e.target.value)} aria-label={f.label} />
          </Label>
        ))}
        {connection === 'cloud' ? (
          <>
            <Label label={provider === 'paytm' ? 'Merchant key' : 'Security token'} hint="Kept on the main PC only; never shown again.">
              <input
                className="input"
                type="password"
                autoComplete="off"
                placeholder={machine?.hasSecret ? 'Saved. Type to replace it.' : provider === 'paytm' ? '16 characters, from Paytm' : 'From Pine Labs'}
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                aria-label="Secret key"
              />
            </Label>
            <div className="edc:grid edc:gap-3 edc:sm:grid-cols-2">
              <Label label="Server">
                <select className="input" value={cfg.env ?? 'test'} onChange={(e) => set('env', e.target.value)} aria-label="Server">
                  <option value="test">Test (no real money)</option>
                  <option value="live">Live</option>
                </select>
              </Label>
              {provider === 'paytm' && cfg.env === 'live' ? (
                <Label label="Live server address">
                  <input className="input" placeholder="https://… (from Paytm)" value={cfg.liveUrl ?? ''} onChange={(e) => set('liveUrl', e.target.value)} aria-label="Live server address" />
                </Label>
              ) : null}
            </div>
          </>
        ) : null}
        <div>
          <span className="edc:mb-1 edc:block edc:font-semibold">Use it for</span>
          <div className="edc:flex edc:flex-wrap edc:gap-4">
            {(['CARD', 'UPI'] as const).map((m) => (
              <label key={m} className="edc:flex edc:items-center edc:gap-2">
                <input
                  type="checkbox"
                  className="edc:h-5 edc:w-5"
                  disabled={pineCable && m === 'UPI'}
                  checked={pineCable ? m === 'CARD' : modes.includes(m)}
                  onChange={(e) => setModes((ms) => (e.target.checked ? [...ms, m] : ms.filter((x) => x !== m)))}
                />
                {m === 'CARD' ? 'Card payments' : 'UPI payments'}
              </label>
            ))}
          </div>
          {pineCable ? <p className="edc:mt-1 edc:text-xs edc:text-muted-foreground">Pine Labs by cable takes cards here; use the internet connection for UPI.</p> : null}
        </div>
        <div className="edc:flex edc:flex-wrap edc:gap-4">
          <label className="edc:flex edc:items-center edc:gap-2">
            <input type="checkbox" className="edc:h-5 edc:w-5" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} />
            Default machine at Settle
          </label>
          {machine ? (
            <label className="edc:flex edc:items-center edc:gap-2">
              <input type="checkbox" className="edc:h-5 edc:w-5" checked={active} onChange={(e) => setActive(e.target.checked)} />
              Switched on
            </label>
          ) : null}
        </div>
        {error ? (
          <p className="edc:font-semibold edc:text-danger" role="alert">
            {error}
          </p>
        ) : null}
        <div className="edc:flex edc:justify-end edc:gap-2">
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const timeOf = (ms: number) => new Date(ms).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });

/** The daily check: every amount sent to a machine, matched with bills. "Approved, not settled" and "unclear" need a look. */
function DailyMatch({ host }: { host: Host }) {
  const [day, setDay] = useState(today);
  const [r, setR] = useState<{ rows: MatchRow[]; approvedTotalPaise: number; notSettled: number; unclear: number } | null>(null);
  const [err, setErr] = useState('');
  const load = useCallback(() => {
    host.api.get<typeof r>(`/report?from=${day}&to=${day}`).then(setR, (e: unknown) => setErr(message(e)));
  }, [host, day]);
  useEffect(load, [load]);
  const reverse = async (x: MatchRow) => {
    if (!window.confirm(`Reverse ${rupees(x.amountPaise)} on ${x.machine}? The guest gets the money back on the card or UPI. Void the bill in DinePOS as well.`)) return;
    try {
      const v = await host.api.command<{ txnId: string }>('EdcStartVoid', { txnId: x.id });
      await host.api.post(`/charges/${v.result.txnId}/drive`);
      setTimeout(load, 3000);
    } catch (e) {
      setErr(message(e));
    }
  };
  return (
    <section className="edc:mt-6 edc:rounded-xl edc:border edc:border-border edc:bg-card edc:p-4" aria-label="Daily match">
      <div className="edc:mb-2 edc:flex edc:flex-wrap edc:items-center edc:gap-3">
        <h3 className="edc:font-semibold">Daily match</h3>
        <input type="date" className="input edc:h-9 edc:w-44" value={day} max={today()} onChange={(e) => setDay(e.target.value || today())} aria-label="Day" />
        {r ? (
          <span className="edc:text-sm edc:text-muted-foreground">
            Approved on machines: <b className="edc:text-foreground">{rupees(r.approvedTotalPaise)}</b>
          </span>
        ) : null}
      </div>
      {err ? (
        <p role="alert" className="edc:mb-2 edc:text-sm edc:text-danger">
          {err}
        </p>
      ) : null}
      {r && (r.notSettled > 0 || r.unclear > 0) ? (
        <p role="alert" className="edc:mb-2 edc:text-sm edc:font-semibold edc:text-danger">
          {r.notSettled > 0 ? `${r.notSettled} approved but the bill not settled. ` : ''}
          {r.unclear > 0 ? `${r.unclear} unclear: check the machine’s slips.` : ''}
        </p>
      ) : null}
      {!r ? (
        <p className="edc:text-sm edc:text-muted-foreground">Loading…</p>
      ) : r.rows.length === 0 ? (
        <p className="edc:text-sm edc:text-muted-foreground">No machine payments on this day.</p>
      ) : (
        <div className="edc:overflow-x-auto">
          <table className="edc:w-full edc:text-sm">
            <thead className="edc:text-left edc:text-xs edc:text-muted-foreground">
              <tr>
                <th className="edc:p-2">Time</th>
                <th className="edc:p-2">Machine</th>
                <th className="edc:p-2">Payment</th>
                <th className="edc:p-2">Result</th>
                <th className="edc:p-2 edc:text-right">Amount</th>
                <th className="edc:p-2">Bill</th>
                <th className="edc:p-2">Match</th>
                <th className="edc:p-2" />
              </tr>
            </thead>
            <tbody>
              {r.rows.map((x) => (
                <tr key={x.id} className="edc:border-t edc:border-border">
                  <td className="edc:p-2 edc:tabular-nums">{timeOf(x.at)}</td>
                  <td className="edc:p-2">{x.machine}</td>
                  <td className="edc:p-2">{x.what}</td>
                  <td className="edc:p-2" title={x.message}>
                    {x.status}
                  </td>
                  <td className="edc:p-2 edc:text-right edc:tabular-nums">{x.amountPaise ? rupees(x.amountPaise) : ''}</td>
                  <td className="edc:p-2">{x.billNo}</td>
                  <td className={`edc:p-2 ${x.match.startsWith('APPROVED, NOT SETTLED') ? 'edc:font-semibold edc:text-danger' : ''}`}>
                    {x.match}
                    {x.approval ? <span className="edc:block edc:text-xs edc:text-muted-foreground">{x.approval}</span> : null}
                  </td>
                  <td className="edc:p-2">
                    {x.canReverse && host.can('bill.void', true) ? (
                      <button className="btn edc:h-8 edc:px-2 edc:text-xs edc:text-danger" onClick={() => void reverse(x)}>
                        Reverse on machine
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="edc:mt-2 edc:text-xs edc:text-muted-foreground">A guest is never charged twice: anything unclear shows as “check the machine”.</p>
    </section>
  );
}
