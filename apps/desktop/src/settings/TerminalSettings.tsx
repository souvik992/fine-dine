import { CheckCircle2, PlugZap } from 'lucide-react';
import { useState } from 'react';
import { ApiClient, ApiError } from '../api/client.js';
import { normaliseServerUrl } from '../api/settings.js';
import { useApp } from '../app-context.js';
import { IDLE_MAX, IDLE_MIN, saveIdleLock, useIdleLockSetting } from '../auth/idle-lock.js';
import { serverBridge, useMainComputer } from '../desktop-bridge.js';
import { ServerPanel } from '../server/ServerPanel.js';
import { SwitchRow } from './common.js';
import { saveTouchChoice, useTouchChoice, useTouchKeyboard, type TouchChoice } from '../keyboard/touch-setting.js';
import { FindServers } from './FindServers.js';

interface Health {
  ok: boolean;
  version: string;
  businessDate: string | null;
}

/** Connection and screen timeout for this terminal, plus server controls for main PC admins. */
export function TerminalSettings({ onSaved }: { onSaved: () => void }) {
  const { session, can } = useApp();
  const mainComputer = useMainComputer();
  const bridge = mainComputer && session && can('admin') ? serverBridge() : null;

  return (
    <div className="space-y-8">
      <div className="max-w-xl">
        <h2 className="font-display text-2xl font-semibold">This terminal</h2>
        <p className="mb-6 mt-1 text-sm text-muted-foreground">
          {mainComputer
            ? 'This is the main computer for your outlet. DinePOS runs the server on this PC.'
            : 'This terminal works with the outlet server on the main PC. Search the network for it, or type its address.'}
        </p>
        <ServerConnection onSaved={onSaved} mainComputer={mainComputer} />
        <ScreenTimeout />
        <TouchKeyboardChoice />
      </div>
      {bridge ? <ServerPanel bridge={bridge} embedded /> : null}
    </div>
  );
}

function ServerConnection({ onSaved, mainComputer }: { onSaved: () => void; mainComputer: boolean }) {
  const { serverUrl, setServerUrl } = useApp();
  const [value, setValue] = useState(serverUrl);
  const [state, setState] = useState<{ kind: 'idle' | 'testing' } | { kind: 'ok'; health: Health; url: string } | { kind: 'error'; message: string }>({ kind: 'idle' });

  const test = async (input = value): Promise<string | null> => {
    let url: string;
    try {
      url = normaliseServerUrl(input);
    } catch (e) {
      setState({ kind: 'error', message: (e as Error).message });
      return null;
    }
    setState({ kind: 'testing' });
    try {
      const health = await new ApiClient({ baseUrl: url, timeoutMs: 4_000 }).get<Health>('/v1/health');
      setState({ kind: 'ok', health, url });
      return url;
    } catch (e) {
      setState({ kind: 'error', message: e instanceof ApiError ? e.message : 'The server did not answer.' });
      return null;
    }
  };

  return (
    <>
      {mainComputer ? null : (
        <div className="mb-4">
          <FindServers
            current={serverUrl}
            onPick={(url) => {
              setValue(url);
              void test(url).then((ok) => {
                if (ok) {
                  setServerUrl(ok);
                  onSaved();
                }
              });
            }}
          />
        </div>
      )}

      <form
        className="rounded-xl border border-border bg-card p-5"
        onSubmit={(e) => {
          e.preventDefault();
          void test().then((url) => {
            if (url) {
              setServerUrl(url);
              onSaved();
            }
          });
        }}
      >
        <label htmlFor="server" className="block text-sm font-semibold">
          Outlet server address
        </label>
        <p className="mb-2 text-xs text-muted-foreground">The main PC&apos;s IP address, e.g. 192.168.1.10. Port 7420 is added if you leave it out.</p>
        <input id="server" className="input" value={value} onChange={(e) => setValue(e.target.value)} spellCheck={false} autoComplete="off" />
        <div aria-live="polite" className="mt-3 min-h-6 text-sm">
          {state.kind === 'testing' ? <span className="text-muted-foreground">Checking…</span> : null}
          {state.kind === 'ok' ? (
            <span className="flex items-center gap-1.5 font-semibold text-ok">
              <CheckCircle2 className="h-4 w-4" /> Connected to DinePOS {state.health.version}
              {state.health.businessDate ? `, business date ${state.health.businessDate}` : ''}
            </span>
          ) : null}
          {state.kind === 'error' ? (
            <span role="alert" className="font-semibold text-danger">
              {state.message}
            </span>
          ) : null}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="btn" onClick={() => void test()} disabled={state.kind === 'testing'}>
            <PlugZap className="h-4 w-4" /> Test connection
          </button>
          <button type="submit" className="btn btn-primary" disabled={state.kind === 'testing'}>
            Save and connect
          </button>
        </div>
      </form>
    </>
  );
}

/**
 * Screen timeout: when on, the terminal locks itself after this many minutes with nobody touching it (the sign-in
 * stays; the same person's PIN opens it, like the Lock button). Kept on this terminal only.
 */
function ScreenTimeout() {
  const setting = useIdleLockSetting();
  const [minutes, setMinutes] = useState(String(setting.minutes));
  const n = Number(minutes);
  const valid = Number.isInteger(n) && n >= IDLE_MIN && n <= IDLE_MAX;
  return (
    <section className="mt-6 rounded-xl border border-border bg-card px-5 py-2" aria-label="Screen timeout">
      <SwitchRow
        checked={setting.on}
        onChange={(on) => saveIdleLock({ on, minutes: valid ? n : setting.minutes })}
        label="Screen timeout"
        hint={setting.on ? 'On: the screen locks when nobody uses this terminal for a while. The same person types their PIN to carry on.' : 'Off: the screen stays open until someone presses Lock or signs out.'}
      />
      {setting.on ? (
        <div className="border-t border-border py-3">
          <label htmlFor="idle-minutes" className="block text-sm font-semibold">
            Lock after (minutes of no use)
          </label>
          <div className="mt-1 flex items-center gap-2">
            <input
              id="idle-minutes"
              className="input w-24 text-center"
              inputMode="numeric"
              maxLength={3}
              value={minutes}
              onChange={(e) => {
                const v = e.target.value.replace(/\D/g, '');
                setMinutes(v);
                const m = Number(v);
                if (Number.isInteger(m) && m >= IDLE_MIN && m <= IDLE_MAX) saveIdleLock({ on: true, minutes: m });
              }}
            />
            <span className="text-sm text-muted-foreground">minutes</span>
          </div>
          <p className={`mt-1 text-xs ${valid ? 'text-muted-foreground' : 'font-semibold text-danger'}`}>{valid ? 'Saved on this terminal.' : `Enter ${IDLE_MIN} to ${IDLE_MAX} minutes.`}</p>
        </div>
      ) : null}
    </section>
  );
}

/** The on-screen keyboard on this terminal: as the outlet says (Settings › Outlet & bills), or on/off here only. */
function TouchKeyboardChoice() {
  const choice = useTouchChoice();
  const on = useTouchKeyboard();
  const options: Array<[TouchChoice, string]> = [
    ['outlet', 'As the outlet'],
    ['on', 'On'],
    ['off', 'Off'],
  ];
  return (
    <section className="mt-6 rounded-xl border border-border bg-card px-5 py-3" aria-label="On-screen keyboard">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-semibold">On-screen keyboard</p>
          <p className="text-sm text-muted-foreground">
            {on ? 'On here: number pad and keyboard on screen for touch.' : 'Off here: boxes are typed with a keyboard.'}
          </p>
        </div>
        <span className="seg" role="radiogroup" aria-label="On-screen keyboard on this terminal">
          {options.map(([v, label]) => (
            <button key={v} type="button" role="radio" aria-checked={choice === v} className="seg-item px-3" onClick={() => saveTouchChoice(v)}>
              {label}
            </button>
          ))}
        </span>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">Saved on this terminal.</p>
    </section>
  );
}
