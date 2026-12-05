import { newId, type LicenceInfo, type LoginResult } from '@dinepos/shared';
import { ArrowLeft, ArrowRight, Eye, EyeOff, KeyRound, Lock, Mail, ShieldCheck, Sparkles, Store, UserRound } from 'lucide-react';
import { useState, type ComponentType, type ReactNode } from 'react';
import { ApiError } from '../api/client.js';
import { useApp } from '../app-context.js';
import { BrandLogo } from '../components/Brand.js';
import { loadAccountEmail, looksLikeEmail, saveAccountEmail } from './account-email.js';

type Step = 'account' | 'outlet';
type Icon = ComponentType<{ className?: string }>;

/**
 * First run, in two steps that slide one into the other:
 * 1. the DinePOS account (email and password), which starts the 30-day free trial on this PC;
 * 2. the outlet: restaurant name and the owner's sign-in (name and PIN).
 * Finishing sets up the outlet, then activates the trial with the new owner's session (POST /v1/licence/activate, the
 * same as Settings › Licence), then signs the owner in. The email is remembered on this terminal; the password never is.
 * If the trial cannot start (wrong password, no internet, trial already used), the outlet stays set up and the first
 * step comes back with the reason: try again, or go on without the trial and activate later in Settings › Licence.
 */
export function SetupScreen({ onDone }: { onDone: () => void }) {
  const { api, signIn } = useApp();
  const [step, setStep] = useState<Step>('account');
  const [motion, setMotion] = useState<'next' | 'back' | null>(null);
  const [account, setAccount] = useState({ email: loadAccountEmail(), password: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [form, setForm] = useState({ outletName: '', ownerName: '', pin: '', pin2: '' });
  /** Set once SetupOutlet succeeded: the owner's session, kept back until the trial has been tried. */
  const [owner, setOwner] = useState<LoginResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'setup' | 'trial' | null>(null);

  const emailOk = looksLikeEmail(account.email);
  const accountReady = emailOk && account.password.length > 0;
  const pinOk = /^\d{4,6}$/.test(form.pin);
  const outletReady = !!form.outletName.trim() && !!form.ownerName.trim() && pinOk && form.pin === form.pin2;

  const go = (to: Step) => {
    setMotion(to === 'outlet' ? 'next' : 'back');
    setStep(to);
    setError(null);
  };

  const finish = (login: LoginResult) => {
    setAccount((a) => ({ ...a, password: '' }));
    signIn(login);
    onDone();
  };

  /** Starts the trial with the owner's session. True when this PC ends up licensed (or licences are not checked). */
  const startTrial = async (login: LoginResult): Promise<boolean> => {
    const before = await api.get<LicenceInfo>('/v1/licence').catch(() => null);
    if (before && (!before.enforced || before.state === 'ok')) return true; // a development run, or already licensed
    try {
      await api.send('POST', '/v1/licence/activate', { mode: 'trial', email: account.email.trim(), password: account.password }, { 'x-user-session': login.token });
      return true;
    } catch (e) {
      // DinePOS Cloud can answer after this terminal stopped waiting: the trial may be installed all the same.
      const after = await api.get<LicenceInfo>('/v1/licence').catch(() => null);
      if (after && (after.state === 'ok' || after.state === 'expiring')) return true;
      setError(
        `${e instanceof ApiError ? e.message : 'The free trial could not be started.'} Your outlet is set up: check the account details and try again, or continue without the trial and start it later in Settings › Licence.`,
      );
      return false;
    }
  };

  const submit = async () => {
    if (!outletReady || !accountReady || busy) return;
    setBusy('setup');
    setError(null);
    let login = owner;
    try {
      if (!login) {
        const ownerId = newId();
        await api.command('SetupOutlet', { outletName: form.outletName.trim(), ownerId, ownerName: form.ownerName.trim(), pin: form.pin });
        login = await api.send<LoginResult>('POST', '/v1/sessions', { userId: ownerId, pin: form.pin });
        setOwner(login);
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not finish the setup.');
      setBusy(null);
      return;
    }
    saveAccountEmail(account.email);
    setBusy('trial');
    if (await startTrial(login)) return finish(login);
    setBusy(null);
    go('account');
  };

  /** The first step again after a refused trial: the outlet exists, so only the trial is retried. */
  const retryTrial = async () => {
    if (!owner || !accountReady || busy) return;
    setBusy('trial');
    setError(null);
    saveAccountEmail(account.email);
    if (await startTrial(owner)) return finish(owner);
    setBusy(null);
  };

  const field = <T extends Record<string, string>>(
    values: T,
    set: (v: T) => void,
    key: keyof T & string,
    label: string,
    Icon: Icon,
    placeholder: string,
    extra: Record<string, unknown> = {},
    after?: ReactNode,
  ) => (
    <label className="block min-w-0 text-sm font-semibold">
      {label}
      <span className="relative mt-1 block">
        <Icon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <input className={`input h-11 pl-9 ${after ? 'pr-11' : ''}`} placeholder={placeholder} value={values[key]} onChange={(e) => set({ ...values, [key]: e.target.value })} {...extra} />
        {after}
      </span>
    </label>
  );

  const errorText = error ? (
    <p role="alert" className="mt-3 text-sm font-semibold text-danger">
      {error}
    </p>
  ) : null;

  const accountStep = (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (owner) void retryTrial();
        else if (accountReady) go('outlet');
      }}
    >
      <h1 className="font-display text-2xl font-semibold sm:text-3xl">Welcome to DinePOS</h1>
      <p className="mb-5 mt-1 text-sm text-muted-foreground">
        Set up your outlet to start taking orders. First, sign in with your DinePOS account: it starts your 30-day free trial with every feature.
      </p>
      <div className="space-y-3">
        {field(account, setAccount, 'email', 'Email', Mail, 'Enter your account email', {
          type: 'email',
          autoComplete: 'username',
          autoFocus: true,
          'data-autofocus': true,
          maxLength: 254,
          'aria-label': 'Account email',
        })}
        {account.email && !emailOk ? <p className="text-sm font-semibold text-danger">Enter a full email address, like name@restaurant.in.</p> : null}
        {field(
          account,
          setAccount,
          'password',
          'Password',
          KeyRound,
          'Enter your account password',
          { type: showPassword ? 'text' : 'password', autoComplete: 'current-password', maxLength: 200, 'aria-label': 'Account password' },
          <button
            type="button"
            className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground"
            onClick={() => setShowPassword((v) => !v)}
            aria-label={showPassword ? 'Hide password' : 'Show password'}
            aria-pressed={showPassword}
          >
            {showPassword ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
          </button>,
        )}
      </div>
      <p className="mt-4 flex gap-2 text-xs text-muted-foreground">
        <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden />
        <span>
          No account yet? Create one at <span className="font-semibold text-foreground">portal.posinext.com</span>. The trial needs internet once; billing then works
          offline. Your password is not stored on this PC.
        </span>
      </p>
      {errorText}
      {owner ? (
        <>
          <button type="submit" className="btn btn-primary mt-5 h-12 w-full rounded-xl text-base" disabled={!accountReady || !!busy}>
            <Sparkles className="h-4 w-4" aria-hidden /> {busy ? 'Starting your trial…' : 'Try the free trial again'}
          </button>
          <button type="button" className="btn mt-2 h-11 w-full rounded-xl" disabled={!!busy} onClick={() => finish(owner)}>
            Continue without the trial
          </button>
        </>
      ) : (
        <button type="submit" className="btn btn-primary mt-5 h-12 w-full rounded-xl text-base" disabled={!accountReady}>
          Continue <ArrowRight className="h-4 w-4" aria-hidden />
        </button>
      )}
    </form>
  );

  const outletStep = (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <button type="button" className="mb-2 inline-flex items-center gap-1 text-sm font-semibold text-muted-foreground hover:text-foreground" onClick={() => go('account')} disabled={!!busy}>
        <ArrowLeft className="h-4 w-4" aria-hidden /> Back
      </button>
      <h1 className="font-display text-2xl font-semibold sm:text-3xl">Your outlet</h1>
      <p className="mb-5 mt-1 text-sm text-muted-foreground">Your restaurant&apos;s name and the owner&apos;s sign-in for this counter.</p>
      <div className="space-y-3">
        {field(form, setForm, 'outletName', 'Restaurant name (printed on bills)', Store, 'Enter restaurant name', { 'data-autofocus': true, autoFocus: true, maxLength: 60 })}
        {field(form, setForm, 'ownerName', 'Owner name', UserRound, 'Enter owner name', { maxLength: 40 })}
        <div className="grid grid-cols-2 gap-3">
          {field(form, setForm, 'pin', 'Owner PIN (4–6 digits)', Lock, 'Enter PIN', { type: 'password', inputMode: 'numeric', maxLength: 6, autoComplete: 'new-password' })}
          {field(form, setForm, 'pin2', 'Type the PIN again', Lock, 'Re-enter PIN', { type: 'password', inputMode: 'numeric', maxLength: 6, autoComplete: 'new-password' })}
        </div>
        {form.pin && !pinOk ? <p className="text-sm font-semibold text-danger">A PIN has 4 to 6 digits.</p> : null}
        {pinOk && form.pin2 && form.pin !== form.pin2 ? <p className="text-sm font-semibold text-danger">The two PINs are different.</p> : null}
      </div>
      <p className="mt-4 flex gap-2 text-xs text-muted-foreground">
        <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden />
        <span>The owner can add staff, tables, the menu and printers in Settings afterwards. Keep the PIN private.</span>
      </p>
      {errorText}
      <button type="submit" className="btn btn-primary mt-5 h-12 w-full rounded-xl text-base" disabled={!outletReady || !!busy}>
        {busy === 'setup' ? 'Setting up…' : busy === 'trial' ? 'Starting your 30-day trial…' : 'Start 30-day free trial'}
      </button>
    </form>
  );

  return (
    <div className="flex h-full justify-center overflow-y-auto bg-background px-4 py-5 sm:items-center sm:px-6">
      <div className="h-fit w-full max-w-md overflow-x-hidden sm:rounded-2xl sm:border sm:border-border sm:bg-card sm:p-6 sm:shadow-sm">
        <div className="flex items-center justify-between gap-3">
          <BrandLogo size={34} />
          <StepDots step={step} />
        </div>
        <SetupArt />
        <div key={step} className={motion === 'next' ? 'setup-slide-next' : motion === 'back' ? 'setup-slide-back' : undefined}>
          {step === 'account' ? accountStep : outletStep}
        </div>
      </div>
    </div>
  );
}

function StepDots({ step }: { step: Step }) {
  const n = step === 'account' ? 1 : 2;
  return (
    <div className="flex items-center gap-2 text-xs font-semibold text-muted-foreground" aria-label={`Step ${n} of 2`}>
      <span aria-hidden>Step {n} of 2</span>
      <span className="flex gap-1" aria-hidden>
        {[1, 2].map((i) => (
          <span key={i} className={`h-1.5 rounded-full transition-all duration-300 ${i === n ? 'w-5 bg-primary' : 'w-1.5 bg-border'}`} />
        ))}
      </span>
    </div>
  );
}

/** A billing terminal and a receipt printer on a counter, in the brand colours (hidden on a phone held sideways). */
function SetupArt() {
  return (
    <div className="my-4 overflow-hidden rounded-2xl bg-accent short:hidden" aria-hidden>
      <svg viewBox="0 0 360 150" className="block h-auto w-full">
        <rect x="0" y="112" width="360" height="38" fill="var(--secondary)" />
        <circle cx="60" cy="18" r="9" fill="var(--warn)" opacity=".5" />
        <path d="M60 0v9" stroke="var(--accent-foreground)" strokeWidth="2" opacity=".4" />
        {/* terminal */}
        <rect x="112" y="30" width="118" height="76" rx="9" fill="var(--foreground)" />
        <rect x="119" y="37" width="104" height="62" rx="5" fill="var(--primary)" />
        <path d="M159 55v10M164 55v10M169 55v10M159 65a5 5 0 0 0 10 0M164 70v14" stroke="var(--primary-foreground)" strokeWidth="2.6" strokeLinecap="round" fill="none" />
        <path d="M177 53c4 .4 6.5 5.5 6.5 12l-3 6v13a1.8 1.8 0 0 1-3.5 0V54z" fill="var(--primary-foreground)" />
        <path d="M163 106h16l6 8h-28z" fill="var(--foreground)" />
        {/* printer and its receipt */}
        <rect x="246" y="78" width="62" height="34" rx="7" fill="var(--foreground)" opacity=".85" />
        <path d="M258 80V52h38v28" fill="var(--card)" stroke="var(--border)" />
        <path d="M265 60h24M265 66h18M265 72h22" stroke="var(--muted-foreground)" strokeWidth="2" strokeLinecap="round" />
        {/* a plant */}
        <rect x="52" y="92" width="22" height="20" rx="4" fill="var(--card)" />
        <path d="M63 92c-10-8-12-22-4-30 2 10 6 14 4 30zM63 92c8-10 18-12 22-6-8 2-14 4-22 6z" fill="var(--ok)" opacity=".7" />
      </svg>
    </div>
  );
}
