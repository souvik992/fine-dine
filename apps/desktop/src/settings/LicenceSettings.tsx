import type { LicenceAccountInfo, LicenceInfo } from '@dinepos/shared';
import { ApiError } from '@dinepos/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Gift, KeyRound, LogIn, RefreshCw, ShieldAlert, ShieldCheck, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { useApp } from '../app-context.js';
import { loadAccountEmail } from '../auth/account-email.js';
import { ErrorText, SectionHeader, useSave } from './common.js';

const STATE_TEXT: Record<LicenceInfo['state'], string> = {
  dev: 'Development run',
  none: 'Not licensed',
  invalid: 'Key not valid here',
  ok: 'Licensed',
  expiring: 'Ending soon',
  grace: 'Ended: grace period',
  expired: 'Ended',
};

const CLOUD_REQUEST_TIMEOUT = 25_000;
const UNLINKED_ACCOUNT: LicenceAccountInfo = { email: null, canRefresh: false, freeRequest: null };
type AccountAction = 'trial' | 'signin' | 'free' | 'refresh';
interface AccountResult {
  licence: LicenceInfo;
  account?: LicenceAccountInfo;
}

function AccountActivation({ licence }: { licence: LicenceInfo }) {
  const { api } = useApp();
  const queryClient = useQueryClient();
  const accountQuery = useQuery({
    queryKey: ['licence-account'],
    queryFn: async () => {
      try {
        return await api.get<LicenceAccountInfo>('/v1/licence/account');
      } catch (e) {
        if (e instanceof ApiError && e.code === 'NOT_FOUND') return null;
        throw e;
      }
    },
  });
  const olderServer = accountQuery.data === null;
  const account = olderServer ? UNLINKED_ACCOUNT : accountQuery.data;
  const [email, setEmail] = useState(loadAccountEmail);
  const [password, setPassword] = useState('');
  const [confirmAction, setConfirmAction] = useState<'signin' | 'free' | null>(null);
  const [busy, setBusy] = useState<AccountAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const accountEmail = account?.email ?? email.trim();
  const activeLicence = licence.state === 'ok' || licence.state === 'expiring';
  const showFree = licence.plan !== 'free' || licence.state === 'grace' || licence.state === 'expired';
  const ready = accountEmail.length > 3 && password.length > 0 && busy === null;

  const applyResult = (r: AccountResult) => {
    queryClient.setQueryData(['licence'], r.licence);
    if (r.account) queryClient.setQueryData(['licence-account'], r.account);
    void queryClient.invalidateQueries({ queryKey: ['health'] });
    void queryClient.invalidateQueries({ queryKey: ['day'] });
  };

  const go = async (mode: AccountAction) => {
    setBusy(mode);
    setError(null);
    setDone(null);
    try {
      const credentials = { email: accountEmail, password };
      if (mode === 'refresh') {
        const r = await api.send<AccountResult & { message: string | null }>('POST', '/v1/licence/refresh', undefined, {}, CLOUD_REQUEST_TIMEOUT);
        applyResult(r);
        setDone(r.message);
      } else if (mode === 'free') {
        const r = await api.send<{ ticket: number | null; again: boolean }>('POST', '/v1/licence/free-request', credentials, {}, CLOUD_REQUEST_TIMEOUT);
        const ticket = r.ticket === null ? '' : ` (ticket #${r.ticket})`;
        setDone(r.again ? `Your request is already with the PosiNext team${ticket}.` : `Request sent${ticket}. PosiNext will email you after review.`);
        void accountQuery.refetch();
      } else {
        const r = await api.send<AccountResult>('POST', '/v1/licence/activate', { mode, ...credentials }, {}, CLOUD_REQUEST_TIMEOUT);
        applyResult(r);
        setDone(r.account ? 'Account connected.' : 'Licence installed.');
      }
      setPassword('');
      setConfirmAction(null);
    } catch (e) {
      const noMatchingLicence = e instanceof ApiError && (e.details as { reason?: string } | undefined)?.reason === 'no_licence';
      setError(mode === 'signin' && activeLicence && noMatchingLicence
        ? `This PC already has an active licence for ${licence.licensee}. PosiNext Cloud could not match it to ${accountEmail}. Sign in with the account that owns the licence, or ask PosiNext to check the assignment using the hardware ID above.`
        : e instanceof ApiError ? e.message : 'Could not reach the outlet server.');
    } finally {
      setBusy(null);
    }
  };

  const confirm = (action: 'signin' | 'free') => {
    setError(null);
    setDone(null);
    setPassword('');
    setConfirmAction(action);
  };

  return (
    <div className="mb-6 rounded-xl border border-border bg-card p-4" data-testid="licence-account">
      <p className="font-semibold">Your DinePOS account</p>
      {account?.email ? (
        <p className="mb-3 mt-1 break-all text-sm text-muted-foreground">Linked account <span className="font-semibold text-foreground">{account.email}</span></p>
      ) : account ? (
        <p className="mb-3 text-sm text-muted-foreground">
          {activeLicence ? 'Sign in with the DinePOS account that owns the licence for this PC.' : 'Sign in to start a 30-day free trial or get your licence. Create an account at portal.posinext.com.'}
        </p>
      ) : accountQuery.isError ? (
        <div>
          <ErrorText error={accountQuery.error instanceof ApiError ? accountQuery.error.message : 'Could not load the account.'} />
          <button type="button" className="btn mt-2" disabled={accountQuery.isFetching} onClick={() => void accountQuery.refetch()}>Retry</button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Loading account…</p>
      )}
      {olderServer ? (
        <p className="mb-3 text-sm text-muted-foreground">Update DinePOS on the main computer to save this account and check for licence updates here.</p>
      ) : null}
      {account?.freeRequest ? (
        <p className="mb-3 text-sm" role="status">
          Free licence requested{account.freeRequest.ticket === null ? '' : ` (ticket #${account.freeRequest.ticket})`}. PosiNext will email you after review.
        </p>
      ) : null}
      {account?.email && !confirmAction ? (
        <div className="flex flex-wrap gap-2">
          {account.canRefresh ? (
            <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => void go('refresh')}>
              <RefreshCw className="h-4 w-4" /> {busy === 'refresh' ? 'Checking…' : 'Check for licence update'}
            </button>
          ) : null}
          {showFree ? (
            <button type="button" className="btn" disabled={busy !== null} onClick={() => confirm('free')}>
              <Gift className="h-4 w-4" /> Request free licence
            </button>
          ) : null}
          <button type="button" className="btn" disabled={busy !== null} onClick={() => confirm('signin')}>
            <LogIn className="h-4 w-4" /> Reconnect account
          </button>
        </div>
      ) : account ? (
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) void go(confirmAction ?? 'signin');
          }}
        >
          {!account.email ? (
            <label className="block text-sm font-semibold">
              Email
              <input className="input mt-1" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} disabled={busy !== null} aria-label="Account email" />
            </label>
          ) : null}
          <label className="block text-sm font-semibold">
            Password
            <input className="input mt-1" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} disabled={busy !== null} aria-label="Account password" />
          </label>
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
            {!account.email ? (
              <>
                {!activeLicence ? <button type="button" className="btn btn-primary" disabled={!ready} onClick={() => void go('trial')}>
                  <Sparkles className="h-4 w-4" /> {busy === 'trial' ? 'Starting…' : 'Start 30-day free trial'}
                </button> : null}
                <button type="submit" className="btn" disabled={!ready}>
                  <LogIn className="h-4 w-4" /> {busy === 'signin' ? 'Signing in…' : 'Sign in and get my licence'}
                </button>
                {showFree ? (
                  <button type="button" className="btn" disabled={!ready} onClick={() => void go('free')}>
                    <Gift className="h-4 w-4" /> {busy === 'free' ? 'Sending…' : 'Request free licence'}
                  </button>
                ) : null}
              </>
            ) : (
              <>
                <button type="submit" className="btn btn-primary" disabled={!ready}>
                  {confirmAction === 'free' ? (busy ? 'Sending…' : 'Send request') : (busy ? 'Signing in…' : 'Reconnect account')}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy !== null}
                  onClick={() => {
                    setConfirmAction(null);
                    setPassword('');
                    setError(null);
                  }}
                >
                  Cancel
                </button>
              </>
            )}
          </div>
        </form>
      ) : null}
      <ErrorText error={error} />
      {done ? <p className="mt-3 text-sm" role="status">{done}</p> : null}
    </div>
  );
}

/**
 * Licence (P2-09, docs/07): the status, this PC's hardware id (send it to get a key), seats in use, and installing a
 * key. Without a valid licence no new business day can start; a day in progress is never stopped.
 */
export function LicenceSettings() {
  const { api } = useApp();
  const info = useQuery({ queryKey: ['licence'], queryFn: () => api.get<LicenceInfo>('/v1/licence') });
  const { save, busy, error } = useSave();
  const [key, setKey] = useState('');
  const [copied, setCopied] = useState(false);
  const [installed, setInstalled] = useState<string | null>(null);
  const l = info.data;
  if (!l) return <p className="text-muted-foreground">Loading…</p>;
  const good = l.state === 'ok' || l.state === 'dev';
  const seat = (k: keyof LicenceInfo['used'], label: string) =>
    l.seats ? (
      <li className="flex justify-between">
        <span>{label}</span>
        <span className={`tabular-nums ${l.used[k] > l.seats[k] ? 'font-bold text-danger' : ''}`}>
          {l.used[k]} of {l.seats[k]}
        </span>
      </li>
    ) : null;

  return (
    <div className="max-w-3xl">
      <SectionHeader title="Licence" subtitle="DinePOS runs on a licence key issued for this PC. Without a valid key, a new business day cannot start." />
      <div className={`mb-6 flex items-start gap-3 rounded-xl border-2 p-4 ${good ? 'border-ok' : 'border-danger'}`} data-testid="licence-status">
        {good ? <ShieldCheck className="mt-0.5 h-6 w-6 shrink-0 text-ok" /> : <ShieldAlert className="mt-0.5 h-6 w-6 shrink-0 text-danger" />}
        <div className="flex-1">
          <div className="flex flex-wrap items-center gap-x-2">
            <p className="font-semibold">{STATE_TEXT[l.state]}</p>
            {l.trial || l.plan === 'free' ? <span className="text-sm text-muted-foreground">{l.trial ? 'Trial' : 'Free plan'}</span> : null}
          </div>
          <p className="text-sm">{l.message}</p>
          {l.licensee && l.state !== 'ok' ? (
            <p className="mt-1 text-sm text-muted-foreground">
              {l.licensee} · until {l.expiresAt?.slice(0, 10)}
            </p>
          ) : null}
        </div>
        {l.seats ? (
          <ul className="w-56 space-y-0.5 text-sm" aria-label="Seats">
            {seat('terminals', 'Billing terminals (this PC included)')}
            {seat('captains', 'Captain phones')}
            {seat('kds', 'Kitchen screens')}
          </ul>
        ) : null}
      </div>

      <p className="mb-1 text-sm font-semibold">This PC’s hardware id</p>
      <div className="mb-6 flex items-center gap-2">
        <code className="rounded-lg border border-border bg-card px-3 py-2 font-mono text-lg tracking-wider" data-testid="hardware-id">
          {l.hardwareId}
        </code>
        <button
          className="btn h-10"
          onClick={() => {
            void navigator.clipboard
              ?.writeText(l.hardwareId)
              .then(() => setCopied(true))
              .catch(() => undefined);
          }}
        >
          <Copy className="h-4 w-4" /> {copied ? 'Copied' : 'Copy'}
        </button>
        <span className="text-sm text-muted-foreground">Send this to your DinePOS supplier to get or renew a key.</span>
      </div>

      {l.enforced ? <AccountActivation licence={l} /> : null}

      {l.enforced ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setInstalled(null);
            void save('InstallLicence', { key: key.trim() }).then(async (ok) => {
              if (!ok) return;
              setKey('');
              setInstalled('Licence installed.');
              await info.refetch();
            });
          }}
        >
          <label className="block text-sm font-semibold">
            Or paste a licence key
            <textarea
              className="input mt-1 h-28 resize-y py-2 font-mono text-xs"
              placeholder="Paste the whole key you were sent"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              aria-label="Licence key"
              spellCheck={false}
            />
          </label>
          <ErrorText error={error} />
          {installed ? <p className="mt-2 text-sm font-semibold text-ok">{installed}</p> : null}
          <button type="submit" className="btn btn-primary mt-3" disabled={busy || key.trim().length < 40}>
            <KeyRound className="h-4 w-4" /> Install key
          </button>
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">This is a development run: licence keys are not checked. The installed server always checks them.</p>
      )}
    </div>
  );
}
