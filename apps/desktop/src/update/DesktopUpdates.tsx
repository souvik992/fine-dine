import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowDownToLine, CheckCircle2, Download, PartyPopper, RotateCw, ShieldCheck } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { desktopBridge, type UpdateProgress, type UpdateStatus } from '../desktop-bridge.js';

// The in-app update (electron/desktop-update.ts) in DinePOS's own pop-up. It is offered at day start (the first time this
// terminal opens a business date) and at day end (the day-closed summary); "Later" only closes it, so it comes back at the
// next day start or day end. While an update runs, every DinePOS window shows its progress.

const OFFERED_KEY = 'dinepos.update.offeredForDay';

let dayEndAsk = false;
const listeners = new Set<() => void>();
const setDayEndAsk = (v: boolean) => {
  dayEndAsk = v;
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** Day end (the day-closed summary) asks for the update pop-up when an update is on offer. */
export function offerUpdateAtDayEnd(): void {
  setDayEndAsk(true);
}

/** Day end is closed (signing out): its offer goes with it. */
export function endDayEndOffer(): void {
  if (dayEndAsk) setDayEndAsk(false);
}

function useDesktopUpdate() {
  const bridge = desktopBridge()?.update;
  const status = useQuery({
    queryKey: ['desktop-update'],
    queryFn: () => bridge!.status(),
    enabled: !!bridge,
    refetchInterval: 5 * 60_000,
    retry: false,
  });
  const [live, setLive] = useState<UpdateProgress | null | undefined>(undefined);
  useEffect(() => bridge?.onProgress(setLive), [bridge]);
  const progress = live === undefined ? (status.data?.progress ?? null) : live;
  return { bridge, status: status.data ?? null, progress, setLive };
}

const mb = (bytes: number) => `${(bytes / 1_048_576).toFixed(1)} MB`;

/** The signed release notes as a list ("- " lines), without a leading "DinePOS x.y.z" title line. */
function Notes({ text }: { text: string }) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).filter((l, i) => !(i === 0 && /^DinePOS\s+\d/.test(l)));
  return (
    <ul className="max-h-52 space-y-2 overflow-y-auto pr-1 text-sm">
      {lines.map((l, i) => (
        <li key={i} className="flex gap-2.5">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-ok" />
          <span className="leading-snug">{l.replace(/^[-•*]\s*/, '')}</span>
        </li>
      ))}
    </ul>
  );
}

function Shell({ label, children, onEscape }: { label: string; children: ReactNode; onEscape?: () => void }) {
  useEffect(() => {
    // above any dialog under it (Day end): Esc is ours, not theirs
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      e.preventDefault();
      onEscape?.();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onEscape]);
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]" role="dialog" aria-modal="true" aria-label={label} data-testid="desktop-update">
      <div className="update-pop w-full max-w-md overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">{children}</div>
    </div>
  );
}

function Header({ icon, title, subtitle }: { icon: ReactNode; title: string; subtitle: string }) {
  return (
    <div className="relative bg-gradient-to-br from-primary to-primary/75 px-6 pb-5 pt-6 text-primary-foreground">
      <span className="grid h-12 w-12 place-items-center rounded-xl bg-white/15 ring-1 ring-white/25">{icon}</span>
      <h2 className="mt-3 font-display text-xl leading-tight">{title}</h2>
      <p className="mt-0.5 text-sm text-primary-foreground/80">{subtitle}</p>
    </div>
  );
}

const STEPS = [
  ['downloading', 'Download'],
  ['verifying', 'Check'],
  ['installing', 'Install'],
] as const;

function Progress({ progress, version, onStop, onClose }: { progress: UpdateProgress; version: string | null; onStop: () => void; onClose: () => void }) {
  if (progress.phase === 'failed') {
    return (
      <Shell label="DinePOS update" onEscape={onClose}>
        <Header icon={<AlertTriangle className="h-6 w-6" />} title="The update did not finish" subtitle="Nothing was changed on this computer" />
        <div className="px-6 py-5">
          <p className="text-sm">{progress.message}</p>
          <button data-autofocus autoFocus className="btn btn-primary mt-5 h-11 w-full" onClick={onClose}>
            Close
          </button>
        </div>
      </Shell>
    );
  }
  const step = STEPS.findIndex(([p]) => p === progress.phase);
  const pct = progress.phase === 'downloading' && progress.total ? Math.min(100, Math.floor((progress.received / progress.total) * 100)) : null;
  return (
    <Shell label="Updating DinePOS">
      <Header
        icon={progress.phase === 'installing' ? <RotateCw className="h-6 w-6 animate-spin [animation-duration:2s]" /> : <ArrowDownToLine className="h-6 w-6" />}
        title={progress.phase === 'installing' ? `Installing DinePOS${version ? ` ${version}` : ''}` : `Updating DinePOS${version ? ` to ${version}` : ''}`}
        subtitle={progress.phase === 'installing' ? 'DinePOS closes and opens again by itself' : 'You can keep this window open while it downloads'}
      />
      <div className="px-6 py-5">
        <ol className="mb-4 flex items-center gap-2 text-xs font-semibold">
          {STEPS.map(([p, label], i) => (
            <li key={p} className="flex flex-1 items-center gap-2">
              <span
                className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-[11px] ${
                  i < step ? 'bg-ok text-white' : i === step ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground'
                }`}
              >
                {i < step ? '✓' : i + 1}
              </span>
              <span className={i <= step ? '' : 'text-muted-foreground'}>{label}</span>
              {i < STEPS.length - 1 ? <span className={`h-px flex-1 ${i < step ? 'bg-ok' : 'bg-border'}`} /> : null}
            </li>
          ))}
        </ol>
        <div className="h-2.5 overflow-hidden rounded-full bg-secondary" role="progressbar" aria-valuemin={0} aria-valuemax={100} {...(pct !== null ? { 'aria-valuenow': pct } : {})}>
          {pct !== null ? (
            <div className="h-full rounded-full bg-primary transition-[width] duration-200 ease-out" style={{ width: `${Math.max(2, pct)}%` }} />
          ) : (
            <div className="update-indeterminate h-full w-1/3 rounded-full bg-primary" />
          )}
        </div>
        <div className="mt-2 flex justify-between text-xs tabular-nums text-muted-foreground">
          {progress.phase === 'downloading' ? (
            <>
              <span className="font-semibold text-foreground">{pct}%</span>
              <span>
                {mb(progress.received)} of {mb(progress.total)}
              </span>
            </>
          ) : progress.phase === 'verifying' ? (
            <span className="flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5" /> Checking the download is genuine…
            </span>
          ) : (
            <span>Please do not turn off this computer.</span>
          )}
        </div>
        {progress.phase === 'downloading' ? (
          <button className="btn mt-5 h-11 w-full" onClick={onStop}>
            Cancel
          </button>
        ) : null}
      </div>
    </Shell>
  );
}

function Offer({ status, onLater, onUpdate }: { status: UpdateStatus; onLater: () => void; onUpdate: () => void }) {
  const a = status.available!;
  return (
    <Shell label="DinePOS update" onEscape={onLater}>
      <Header icon={<Download className="h-6 w-6" />} title={`DinePOS ${a.version} is ready`} subtitle={`You have ${status.installed} · ${mb(a.size)} download`} />
      <div className="px-6 py-5">
        <p className="mb-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">What's new</p>
        <Notes text={a.notes} />
        <p className="mt-4 rounded-lg bg-secondary px-3 py-2 text-xs text-muted-foreground">
          {status.mainComputer
            ? 'This is the main computer: the outlet server restarts during the update. Other terminals pause for about a minute and reconnect by themselves.'
            : 'DinePOS closes and opens again by itself after the update. It takes about a minute.'}
        </p>
        <div className="mt-5 flex gap-2">
          <button className="btn h-11 flex-1" onClick={onLater}>
            Later
          </button>
          <button data-autofocus autoFocus className="btn btn-primary h-11 flex-[2]" onClick={onUpdate}>
            <ArrowDownToLine className="h-4 w-4" /> Update now
          </button>
        </div>
      </div>
    </Shell>
  );
}

function Installed({ info, onClose }: { info: { version: string; notes: string }; onClose: () => void }) {
  return (
    <Shell label="DinePOS updated" onEscape={onClose}>
      <Header icon={<PartyPopper className="h-6 w-6" />} title={`DinePOS is updated to ${info.version}`} subtitle="Here is what changed" />
      <div className="px-6 py-5">
        <Notes text={info.notes} />
        <button data-autofocus autoFocus className="btn btn-primary mt-5 h-11 w-full" onClick={onClose}>
          Got it
        </button>
      </div>
    </Shell>
  );
}

/**
 * The update pop-ups for this window. `businessDate`: the open business date once signed in (day start is the first
 * time this terminal sees it); null on the sign-in screen, where only progress and release notes show.
 */
export function DesktopUpdates({ businessDate }: { businessDate: string | null }) {
  const { bridge, status, progress, setLive } = useDesktopUpdate();
  const askedAtDayEnd = useSyncExternalStore(subscribe, () => dayEndAsk);
  const [dayStart, setDayStart] = useState(false);
  const [failedSeen, setFailedSeen] = useState(false);
  const [notesClosed, setNotesClosed] = useState(false);
  const available = status?.available ?? null;

  useEffect(() => {
    if (!businessDate || !available) return;
    if (localStorage.getItem(OFFERED_KEY) === businessDate) return;
    localStorage.setItem(OFFERED_KEY, businessDate);
    setDayStart(true);
  }, [businessDate, available]);

  useEffect(() => {
    if (progress?.phase !== 'failed') setFailedSeen(false);
  }, [progress?.phase]);

  if (!bridge || !status) return null;

  if (progress && !(progress.phase === 'failed' && failedSeen)) {
    return <Progress progress={progress} version={available?.version ?? null} onStop={() => void bridge.stop()} onClose={() => setFailedSeen(true)} />;
  }
  if (status.justInstalled && !notesClosed) {
    return (
      <Installed
        info={status.justInstalled}
        onClose={() => {
          setNotesClosed(true);
          void bridge.notesSeen();
        }}
      />
    );
  }
  if (available && (dayStart || askedAtDayEnd)) {
    const close = () => {
      setDayStart(false);
      setDayEndAsk(false);
    };
    return (
      <Offer
        status={status}
        onLater={close}
        onUpdate={() => {
          close();
          setFailedSeen(false);
          // shown at once; the main process's progress takes over
          setLive({ phase: 'downloading', received: 0, total: available.size });
          void bridge.install();
        }}
      />
    );
  }
  return null;
}
