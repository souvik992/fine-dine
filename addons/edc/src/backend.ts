// Payment machines add-on, server side. Runs inside the DinePOS server through the add-on host (ADR-0004): its own
// tables (edc_*), its own commands (Edc*), staff routes under /v1/addons/edc. Ported from the quickPOS add-on of the
// same name (same companies, same connectors, same safety rules).
//
// A charge never touches a bill until the machine says APPROVED: the amount sent is the printed bill's own total;
// the attempt is an edc_txn row; the company is asked for the result in the background (outside any command); only
// "complete" settles the bill, through DinePOS's own Settle, with the machine's approval code as the payment
// reference. Anything unclear (no answer, the server restarted) becomes UNKNOWN, never FAILED, so a guest is never
// charged twice: the cashier checks the machine and, if it shows approved, settles by hand with the slip.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { connectorFor, TIMING, type MachineRow } from './connectors.js';
import { cleanMachine, FIELDS, InputProblem, istDay, merchantTxnId, PROVIDER_NAME, referenceOf, stableId, STATUS_TEXT, tenderModeOf } from './logic.js';
import { runPowerShell } from './powershell.js';
import type { Connection, Connector, SaleRequest, TerminalResult, TxnMode, TxnStatus } from './types.js';

// ---- the host (apps/server/src/addons/loader.ts); only what this add-on uses ----
interface Actor {
  deviceId: string | null;
  userId: string | null;
  deviceKind?: string | null;
}
interface Ctx {
  db: { prepare(sql: string): { run(...a: unknown[]): unknown; get(...a: unknown[]): unknown; all(...a: unknown[]): unknown[] } };
  commandId: string;
  actor: Actor;
  nowIso: string;
  audit(e: { entity: string; entityId?: string | null; action: string; before?: unknown; after?: unknown; reason?: string | null }): void;
  emit(topics: string | string[], event: string, data: unknown): void;
}
interface Req {
  actor: Actor | null;
  body: unknown;
  query: Record<string, string>;
  params: Record<string, string>;
}
interface Success {
  result: unknown;
  duplicate?: true;
}
interface Host {
  now(): Date;
  timeZone: string;
  log: { info(m: string, d?: unknown): void; warn(m: string, d?: unknown): void };
  PosError: new (code: string, message: string, details?: unknown) => Error;
  db: { get<T>(sql: string, ...p: unknown[]): T | undefined; all<T>(sql: string, ...p: unknown[]): T[] };
  migrations(steps: string[]): void;
  command(def: { type: string; schema: unknown; right: string | null; internal?: boolean; allowWhenDayClosed?: boolean; apply(ctx: Ctx, payload: never): { result?: unknown } | void }): void;
  route(method: 'GET' | 'POST', path: string, handler: (req: Req) => unknown, opts: { access: 'staff' | 'guest'; right?: string | null }): void;
  execute(type: string, payload: unknown, opts: { actor: Actor; commandId?: string; orderId?: string }): Success;
  executeOnce(commandId: string, type: string, payload: unknown, opts: { actor: Actor; orderId?: string }): Success;
  systemActor(): Actor;
  onStop(fn: () => unknown): void;
}

const MIGRATIONS = [
  `CREATE TABLE edc_machine (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     provider TEXT NOT NULL CHECK (provider IN ('paytm', 'pinelabs')),
     connection TEXT NOT NULL CHECK (connection IN ('cloud', 'wired')),
     modes TEXT NOT NULL DEFAULT 'CARD,UPI',
     config_json TEXT NOT NULL DEFAULT '{}',
     is_default INTEGER NOT NULL DEFAULT 0,
     active INTEGER NOT NULL DEFAULT 1,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   -- the merchant key / security token: never sent to any screen
   CREATE TABLE edc_secret (machine_id TEXT PRIMARY KEY REFERENCES edc_machine(id), secret TEXT NOT NULL);
   CREATE TABLE edc_txn (
     id TEXT PRIMARY KEY,
     machine_id TEXT NOT NULL REFERENCES edc_machine(id),
     bill_id TEXT NOT NULL,
     order_id TEXT NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('SALE', 'VOID')),
     mode TEXT NOT NULL CHECK (mode IN ('CARD', 'UPI', 'ANY')),
     amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
     merchant_txn_id TEXT NOT NULL UNIQUE,
     started_ms INTEGER NOT NULL,
     provider_ref TEXT,
     status TEXT NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'FAILED', 'CANCELLED', 'UNKNOWN')),
     result_json TEXT,
     message TEXT,
     settled INTEGER NOT NULL DEFAULT 0,
     original_txn_id TEXT REFERENCES edc_txn(id),
     created_by TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX edc_txn_bill ON edc_txn (bill_id);
   CREATE INDEX edc_txn_status ON edc_txn (status);
   CREATE INDEX edc_txn_started ON edc_txn (started_ms);`,
];

const id26 = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const machineSchema = z
  .object({
    id: id26.nullable().default(null),
    name: z.string().max(60),
    provider: z.enum(['paytm', 'pinelabs']),
    connection: z.enum(['cloud', 'wired']),
    modes: z.array(z.enum(['CARD', 'UPI'])).max(2),
    config: z.record(z.string(), z.union([z.string().max(300), z.number()])),
    secret: z.string().trim().max(200).nullable().default(null),
    isDefault: z.boolean().default(false),
    active: z.boolean().default(true),
  })
  .strict();
const startSchema = z.object({ billId: id26, mode: z.enum(['CARD', 'UPI']), machineId: id26.nullable().default(null) }).strict();
const recordSchema = z
  .object({
    txnId: id26,
    status: z.enum(['PENDING', 'APPROVED', 'FAILED', 'CANCELLED', 'UNKNOWN']),
    message: z.string().max(400),
    result: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

interface MachineFull extends MachineRow {
  name: string;
  modes: string;
  is_default: number;
  active: number;
}
interface TxnRow {
  id: string;
  machine_id: string;
  bill_id: string;
  order_id: string;
  kind: 'SALE' | 'VOID';
  mode: TxnMode;
  amount_paise: number;
  merchant_txn_id: string;
  started_ms: number;
  provider_ref: string | null;
  status: TxnStatus;
  result_json: string | null;
  message: string | null;
  settled: number;
  original_txn_id: string | null;
  created_at: string;
}

const hex = (s: string) => createHash('sha256').update(s).digest('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Lists the PC's COM ports with their Windows names (Paytm by USB cable). Constant script: no values go in. */
const PORTS_SCRIPT = `
$names = @{}
try {
  Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match '\\(COM\\d+\\)' } | ForEach-Object {
    if ($_.Name -match '\\((COM\\d+)\\)') { $names[$matches[1]] = $_.Name }
  }
} catch {}
$out = @()
foreach ($p in [System.IO.Ports.SerialPort]::GetPortNames()) { $out += [pscustomobject]@{ port = $p; name = [string]$names[$p] } }
[Console]::Out.Write((ConvertTo-Json -Compress -InputObject @($out)))
`;

export function register(host: Host): void {
  host.migrations(MIGRATIONS);
  // DinePOS has a fixed set of error codes: the add-on's own ones (TERMINAL_BUSY, AMOUNT_CHANGED, …) travel as
  // INVALID_STATE with `details.reason`
  const CORE_CODES = new Set(['VALIDATION', 'UNAUTHENTICATED', 'FORBIDDEN', 'NOT_FOUND', 'INVALID_STATE']);
  const fail = (code: string, message: string, details?: unknown): never => {
    if (CORE_CODES.has(code)) throw new host.PosError(code, message, details);
    throw new host.PosError('INVALID_STATE', message, { reason: code, ...(details && typeof details === 'object' && !Array.isArray(details) ? details : {}) });
  };
  const machine = (id: string) => host.db.get<MachineFull>('SELECT * FROM edc_machine WHERE id = ?', id);
  const secretOf = (id: string) => host.db.get<{ secret: string }>('SELECT secret FROM edc_secret WHERE machine_id = ?', id)?.secret ?? '';
  const txn = (id: string): TxnRow => host.db.get<TxnRow>('SELECT * FROM edc_txn WHERE id = ?', id) ?? fail('NOT_FOUND', 'Payment attempt not found.');
  const connector = (m: MachineFull): Connector => connectorFor(m, secretOf(m.id));
  const billNoOf = (billId: string) => host.db.get<{ t: string }>('SELECT bill_no_text AS t FROM bill_document WHERE bill_id = ? ORDER BY revision DESC LIMIT 1', billId)?.t ?? null;

  const machineView = (m: MachineFull) => ({
    id: m.id,
    name: m.name,
    provider: m.provider,
    providerName: PROVIDER_NAME[m.provider],
    connection: m.connection,
    modes: m.modes.split(',').filter(Boolean) as Array<'CARD' | 'UPI'>,
    config: JSON.parse(m.config_json) as Record<string, string | number>,
    hasSecret: Boolean(secretOf(m.id)),
    needsSecret: FIELDS[`${m.provider}/${m.connection}`]?.secret ?? false,
    isDefault: m.is_default === 1,
    active: m.active === 1,
  });
  const txnView = (x: TxnRow) => {
    const m = machine(x.machine_id)!;
    return {
      id: x.id,
      kind: x.kind,
      machineId: x.machine_id,
      machineName: m.name,
      provider: m.provider,
      connection: m.connection,
      billId: x.bill_id,
      orderId: x.order_id,
      billNo: billNoOf(x.bill_id),
      mode: x.mode,
      amountPaise: x.amount_paise,
      status: x.status,
      message: x.message,
      result: x.result_json ? (JSON.parse(x.result_json) as Partial<TerminalResult>) : null,
      settled: x.settled === 1,
      canCancel: x.status === 'PENDING' && m.connection === 'cloud',
      createdAt: x.created_at,
    };
  };
  const requestOf = (x: TxnRow): SaleRequest => {
    const no = billNoOf(x.bill_id);
    return { merchantTxnId: x.merchant_txn_id, amount: x.amount_paise, mode: x.mode, reference: no ? `Bill ${no}` : x.merchant_txn_id, startedAt: x.started_ms };
  };

  // ------------------------------------------------------------------ commands (the only writes)

  host.command({
    type: 'EdcSaveMachine',
    schema: machineSchema,
    right: 'admin',
    allowWhenDayClosed: true,
    apply(ctx, p: z.infer<typeof machineSchema>) {
      let clean: ReturnType<typeof cleanMachine>;
      try {
        clean = cleanMachine(p);
      } catch (e) {
        if (e instanceof InputProblem) return fail('VALIDATION', e.message, e.field ? [{ path: e.field, message: e.message }] : undefined);
        throw e;
      }
      const id = p.id ?? ctx.commandId;
      const before = ctx.db.prepare('SELECT name, provider, connection, modes, active FROM edc_machine WHERE id = ?').get(id);
      if (p.id && !before) fail('NOT_FOUND', 'Machine not found.');
      if (before) {
        ctx.db
          .prepare('UPDATE edc_machine SET name = ?, provider = ?, connection = ?, modes = ?, config_json = ?, active = ?, updated_at = ? WHERE id = ?')
          .run(clean.name, p.provider, p.connection, clean.modes.join(','), JSON.stringify(clean.config), p.active ? 1 : 0, ctx.nowIso, id);
      } else {
        ctx.db
          .prepare('INSERT INTO edc_machine (id, name, provider, connection, modes, config_json, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(id, clean.name, p.provider, p.connection, clean.modes.join(','), JSON.stringify(clean.config), p.active ? 1 : 0, ctx.nowIso, ctx.nowIso);
      }
      if (p.secret) ctx.db.prepare('INSERT INTO edc_secret (machine_id, secret) VALUES (?, ?) ON CONFLICT(machine_id) DO UPDATE SET secret = excluded.secret').run(id, p.secret);
      const hasSecret = Boolean(ctx.db.prepare('SELECT 1 FROM edc_secret WHERE machine_id = ?').get(id));
      if (FIELDS[`${p.provider}/${p.connection}`]?.secret && !hasSecret) {
        fail('VALIDATION', p.provider === 'paytm' ? 'Enter the Paytm merchant key.' : 'Enter the Pine Labs security token.', [{ path: 'secret', message: 'Needed' }]);
      }
      if (p.isDefault || !ctx.db.prepare('SELECT 1 FROM edc_machine WHERE is_default = 1 AND active = 1 AND id <> ?').get(id)) {
        ctx.db.prepare('UPDATE edc_machine SET is_default = CASE WHEN id = ? THEN 1 ELSE 0 END').run(id);
      }
      // the key itself never goes into the audit log
      ctx.audit({ entity: 'edc_machine', entityId: id, action: 'edc.machine.save', before: before ?? null, after: { name: clean.name, provider: p.provider, connection: p.connection, modes: clean.modes, active: p.active, keyChanged: Boolean(p.secret) } });
      return { result: { machineId: id } };
    },
  });

  host.command({
    type: 'EdcRemoveMachine',
    schema: z.object({ machineId: id26 }).strict(),
    right: 'admin',
    allowWhenDayClosed: true,
    apply(ctx, p: { machineId: string }) {
      if (!ctx.db.prepare('SELECT 1 FROM edc_machine WHERE id = ?').get(p.machineId)) fail('NOT_FOUND', 'Machine not found.');
      // one that already took payments is only switched off (its history stays)
      if (ctx.db.prepare('SELECT 1 FROM edc_txn WHERE machine_id = ?').get(p.machineId)) ctx.db.prepare('UPDATE edc_machine SET active = 0, is_default = 0, updated_at = ? WHERE id = ?').run(ctx.nowIso, p.machineId);
      else ctx.db.prepare('DELETE FROM edc_machine WHERE id = ?').run(p.machineId);
      ctx.db.prepare('DELETE FROM edc_secret WHERE machine_id = ?').run(p.machineId);
      ctx.audit({ entity: 'edc_machine', entityId: p.machineId, action: 'edc.machine.remove' });
      return { result: { removed: true } };
    },
  });

  /** Sends a printed bill's own total to a machine (the result comes in the background: EdcRecord). */
  host.command({
    type: 'EdcStartCharge',
    schema: startSchema,
    right: 'bill.settle',
    apply(ctx, p: z.infer<typeof startSchema>) {
      const bill = ctx.db.prepare('SELECT id, order_id, state, total_paise FROM bill WHERE id = ?').get(p.billId) as { id: string; order_id: string; state: string; total_paise: number } | undefined;
      if (!bill) fail('NOT_FOUND', 'Bill not found.');
      if (bill!.state !== 'printed') fail('INVALID_STATE', bill!.state === 'settled' ? 'This bill is already settled.' : 'Print the bill first: only a printed bill can be paid on a machine.', { state: bill!.state });
      if (ctx.db.prepare("SELECT 1 FROM edc_txn WHERE bill_id = ? AND kind = 'SALE' AND status = 'PENDING'").get(bill!.id)) fail('TERMINAL_BUSY', 'This bill is already waiting on a machine.');
      if (ctx.db.prepare("SELECT 1 FROM edc_txn WHERE bill_id = ? AND kind = 'SALE' AND status = 'APPROVED' AND settled = 0").get(bill!.id)) {
        fail('ALREADY_PAID_ON_MACHINE', 'A machine already approved a payment for this bill. Finish it instead of charging again.');
      }
      const m = (
        p.machineId
          ? ctx.db.prepare('SELECT * FROM edc_machine WHERE id = ? AND active = 1').get(p.machineId)
          : ctx.db.prepare("SELECT * FROM edc_machine WHERE active = 1 AND (',' || modes || ',') LIKE ? ORDER BY is_default DESC, name LIMIT 1").get(`%,${p.mode},%`)
      ) as MachineFull | undefined;
      if (!m) fail('NO_TERMINAL', 'No payment machine is set up for this. Settings › Payment machines.');
      if (!m!.modes.split(',').includes(p.mode)) fail('VALIDATION', `${m!.name} is not set up for ${p.mode === 'UPI' ? 'UPI' : 'cards'}.`);
      const amount = bill!.total_paise; // DinePOS's own total, never the screen's
      if (amount <= 0) fail('VALIDATION', 'Nothing to charge on this bill.');
      const nowMs = Date.parse(ctx.nowIso);
      ctx.db
        .prepare(
          `INSERT INTO edc_txn (id, machine_id, bill_id, order_id, kind, mode, amount_paise, merchant_txn_id, started_ms, status, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'SALE', ?, ?, ?, ?, 'PENDING', ?, ?, ?)`,
        )
        .run(ctx.commandId, m!.id, bill!.id, bill!.order_id, p.mode, amount, merchantTxnId('TP', nowMs, ctx.commandId), nowMs, ctx.actor.userId, ctx.nowIso, ctx.nowIso);
      ctx.audit({ entity: 'bill', entityId: bill!.id, action: 'edc.charge', after: { machine: m!.name, amountPaise: amount, mode: p.mode, txnId: ctx.commandId } });
      return { result: { txnId: ctx.commandId } };
    },
  });

  /** What a machine said (the add-on's own background work). Only a waiting or unclear attempt changes. */
  host.command({
    type: 'EdcRecord',
    schema: recordSchema,
    right: null,
    internal: true,
    allowWhenDayClosed: true,
    apply(ctx, p: z.infer<typeof recordSchema>) {
      const x = ctx.db.prepare('SELECT status, result_json FROM edc_txn WHERE id = ?').get(p.txnId) as { status: TxnStatus; result_json: string | null } | undefined;
      if (!x || (x.status !== 'PENDING' && x.status !== 'UNKNOWN')) return { result: { changed: false } };
      const keep = Object.fromEntries(Object.entries(p.result).filter(([k, v]) => k !== 'status' && k !== 'message' && v !== undefined && v !== null && v !== ''));
      const merged = { ...(x.result_json ? (JSON.parse(x.result_json) as object) : {}), ...keep };
      ctx.db
        .prepare('UPDATE edc_txn SET status = ?, message = ?, result_json = ?, provider_ref = coalesce(?, provider_ref), updated_at = ? WHERE id = ?')
        .run(p.status, p.message.slice(0, 300), Object.keys(merged).length ? JSON.stringify(merged) : null, typeof keep.providerRef === 'string' ? keep.providerRef : null, ctx.nowIso, p.txnId);
      if (p.status !== x.status) ctx.audit({ entity: 'edc_txn', entityId: p.txnId, action: 'edc.result', before: { status: x.status }, after: { status: p.status, message: p.message.slice(0, 120) } });
      return { result: { changed: true } };
    },
  });

  host.command({
    type: 'EdcMarkSettled',
    schema: z.object({ txnId: id26 }).strict(),
    right: null,
    internal: true,
    allowWhenDayClosed: true,
    apply(ctx, p: { txnId: string }) {
      ctx.db.prepare('UPDATE edc_txn SET settled = 1, updated_at = ? WHERE id = ?').run(ctx.nowIso, p.txnId);
      return { result: { settled: true } };
    },
  });

  /** Reverses an approved machine payment of today on the machine (where the company allows it from billing software). */
  host.command({
    type: 'EdcStartVoid',
    schema: z.object({ txnId: id26 }).strict(),
    right: 'bill.void',
    allowWhenDayClosed: true,
    apply(ctx, p: { txnId: string }) {
      const x = ctx.db.prepare('SELECT * FROM edc_txn WHERE id = ?').get(p.txnId) as TxnRow | undefined;
      if (!x) fail('NOT_FOUND', 'Payment attempt not found.');
      if (x!.kind !== 'SALE' || x!.status !== 'APPROVED') fail('VALIDATION', 'Only an approved machine payment can be reversed.');
      if (istDay(x!.started_ms) !== istDay(Date.parse(ctx.nowIso))) fail('VOID_TOO_LATE', 'Machine payments can be reversed on the same day only. Refund the guest instead.');
      if (ctx.db.prepare("SELECT 1 FROM edc_txn WHERE original_txn_id = ? AND status IN ('PENDING', 'APPROVED')").get(p.txnId)) fail('ALREADY_VOIDED', 'This payment is already reversed (or being reversed).');
      const nowMs = Date.parse(ctx.nowIso);
      ctx.db
        .prepare(
          `INSERT INTO edc_txn (id, machine_id, bill_id, order_id, kind, mode, amount_paise, merchant_txn_id, started_ms, status, original_txn_id, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'VOID', ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?)`,
        )
        .run(ctx.commandId, x!.machine_id, x!.bill_id, x!.order_id, x!.mode, x!.amount_paise, merchantTxnId('TV', nowMs, ctx.commandId), nowMs, p.txnId, ctx.actor.userId, ctx.nowIso, ctx.nowIso);
      ctx.audit({ entity: 'edc_txn', entityId: p.txnId, action: 'edc.void', after: { amountPaise: x!.amount_paise, voidTxnId: ctx.commandId } });
      return { result: { txnId: ctx.commandId } };
    },
  });

  // ------------------------------------------------------------------ talking to the machine (background)

  const record = (txnId: string, status: TxnStatus, r: Partial<TerminalResult> & { message: string }) => {
    const { status: _s, message, ...rest } = r as TerminalResult;
    try {
      host.execute('EdcRecord', { txnId, status, message: String(message ?? ''), result: JSON.parse(JSON.stringify(rest)) as Record<string, unknown> }, { actor: host.systemActor() });
    } catch (e) {
      host.log.warn('payment machines: could not save a result', { txnId, error: String(e) });
    }
  };
  const running = new Set<string>();
  let stopped = false;
  host.onStop(() => {
    stopped = true;
  });

  /** Talks to the machine until the attempt is final. Never throws: problems end as FAILED (not sent) or UNKNOWN. */
  async function drive(id: string, opts: { resume?: boolean } = {}): Promise<void> {
    if (running.has(id)) return;
    running.add(id);
    try {
      let x = txn(id);
      const m = machine(x.machine_id)!;
      const conn = connector(m);
      const req = requestOf(x);
      if (x.kind === 'VOID') {
        const orig = txn(x.original_txn_id!);
        try {
          const r = conn.void
            ? await conn.void({ ...requestOf(orig), reference: req.reference }, JSON.parse(orig.result_json ?? '{}') as TerminalResult, x.merchant_txn_id)
            : { status: 'FAILED' as const, message: 'Reverse this payment on the machine itself.' };
          record(id, r.status === 'APPROVED' ? 'APPROVED' : r.status === 'PENDING' ? 'UNKNOWN' : 'FAILED', r);
        } catch (e) {
          record(id, 'UNKNOWN', { message: `${(e as Error).message} Check the machine.` });
        }
        return;
      }
      if (!opts.resume) {
        let r: TerminalResult;
        try {
          r = await conn.start(req);
        } catch (e) {
          // a cable machine may have taken the money before the answer was lost
          record(id, m.connection === 'wired' ? 'UNKNOWN' : 'FAILED', { message: (e as Error).message });
          return;
        }
        record(id, r.status, r);
        if (r.status !== 'PENDING') return;
      }
      if (!conn.status) return;
      const since = Date.now();
      for (;;) {
        if (stopped) return;
        x = txn(id);
        if (x.status !== 'PENDING') return;
        if (Date.now() - since > TIMING.waitMs) {
          try {
            if (conn.cancel) await conn.cancel(req, x.provider_ref);
          } catch {
            // reported below
          }
          record(id, 'UNKNOWN', { message: 'No answer from the machine in 6 minutes. Check it: if it shows approved, use "Check again".' });
          return;
        }
        await sleep(TIMING.pollMs);
        try {
          const r = await conn.status(req, x.provider_ref);
          if (r.status !== 'PENDING') {
            record(id, r.status, r);
            return;
          }
        } catch {
          // the internet dropped for a moment: keep asking until the time is up
        }
      }
    } catch (e) {
      record(id, 'UNKNOWN', { message: String((e as Error).message ?? e) });
    } finally {
      running.delete(id);
    }
  }

  // waiting payments from before a restart: a cable machine's answer is lost (UNKNOWN); internet machines are asked again
  const boot = setTimeout(() => {
    try {
      const open = host.db.all<{ id: string; kind: string; connection: Connection }>("SELECT x.id, x.kind, m.connection FROM edc_txn x JOIN edc_machine m ON m.id = x.machine_id WHERE x.status = 'PENDING'");
      for (const x of open) {
        if (x.connection === 'wired' || x.kind === 'VOID') record(x.id, 'UNKNOWN', { message: 'DinePOS restarted while waiting for the machine. Check the machine: if it shows approved, settle the bill by hand with the slip.' });
        else void drive(x.id, { resume: true });
      }
    } catch (e) {
      host.log.warn('payment machines: resume failed', String(e));
    }
  }, 0);
  host.onStop(() => clearTimeout(boot));

  // ------------------------------------------------------------------ routes

  const actorOf = (req: Req): Actor => req.actor ?? fail('UNAUTHENTICATED', 'Sign in first.');
  const body = (req: Req) => (req.body ?? {}) as Record<string, unknown>;

  /** The machines (no keys). Settings and the counter. */
  host.route('GET', '/machines', () => host.db.all<MachineFull>('SELECT * FROM edc_machine ORDER BY active DESC, is_default DESC, name').map(machineView), { access: 'staff', right: 'bill.settle' });

  host.route(
    'POST',
    '/machines/:id/check',
    async (req) => {
      const m = machine(req.params.id ?? '') ?? fail('NOT_FOUND', 'Machine not found.');
      return connector(m).check();
    },
    { access: 'staff', right: 'admin' },
  );

  host.route(
    'GET',
    '/serial-ports',
    async () => {
      if (process.platform !== 'win32') return { ports: [], note: 'Paytm by USB cable needs the main PC to be a Windows PC.' };
      const r = await runPowerShell({ script: PORTS_SCRIPT, timeoutMs: 15_000, maxOutput: 32 * 1024 });
      try {
        const list = JSON.parse(r.stdout || '[]') as Array<{ port: string; name: string }>;
        return { ports: list.filter((p) => /^COM\d+$/i.test(p.port)) };
      } catch {
        return { ports: [] };
      }
    },
    { access: 'staff', right: 'admin' },
  );

  host.route(
    'POST',
    '/charges',
    (req) => {
      const b = body(req);
      const res = host.execute('EdcStartCharge', { billId: b.billId, mode: b.mode, machineId: b.machineId ?? null }, { actor: actorOf(req), ...(typeof b.commandId === 'string' ? { commandId: b.commandId } : {}) });
      const id = (res.result as { txnId: string }).txnId;
      if (txn(id).status === 'PENDING') void drive(id);
      return txnView(txn(id));
    },
    { access: 'staff', right: 'bill.settle' },
  );

  host.route('GET', '/charges/:id', (req) => txnView(txn(req.params.id ?? '')), { access: 'staff', right: 'bill.settle' });

  /** After a reload: the attempt of this bill that still needs attention (waiting, approved but not settled, unclear). */
  host.route(
    'GET',
    '/bills/:id/charge',
    (req) => {
      const x = host.db.get<TxnRow>(
        "SELECT * FROM edc_txn WHERE bill_id = ? AND kind = 'SALE' AND (status IN ('PENDING', 'UNKNOWN') OR (status = 'APPROVED' AND settled = 0)) ORDER BY started_ms DESC LIMIT 1",
        req.params.id ?? '',
      );
      return { charge: x ? txnView(x) : null };
    },
    { access: 'staff', right: 'bill.settle' },
  );

  host.route(
    'POST',
    '/charges/:id/cancel',
    async (req) => {
      const x = txn(req.params.id ?? '');
      if (x.status !== 'PENDING') return txnView(x);
      const conn = connector(machine(x.machine_id)!);
      if (!conn.cancel) fail('CANCEL_ON_MACHINE', 'Press Cancel on the machine. DinePOS waits for its answer.');
      const r = await conn.cancel!(requestOf(x), x.provider_ref);
      if (r.status !== 'CANCELLED') fail('CANCEL_FAILED', r.message);
      record(x.id, 'CANCELLED', r);
      return txnView(txn(x.id));
    },
    { access: 'staff', right: 'bill.settle' },
  );

  host.route(
    'POST',
    '/charges/:id/recheck',
    async (req) => {
      const x = txn(req.params.id ?? '');
      if (x.status !== 'UNKNOWN' && x.status !== 'PENDING') return txnView(x);
      const conn = connector(machine(x.machine_id)!);
      if (!conn.status) fail('CHECK_ON_MACHINE', 'This machine cannot be asked from DinePOS. Look at its screen or last slip.');
      const r = await conn.status!(requestOf(x), x.provider_ref).catch((e: Error) => ({ status: 'PENDING' as const, message: e.message }));
      if (r.status !== 'PENDING') record(x.id, r.status, r);
      return { ...txnView(txn(x.id)), ...(r.status === 'PENDING' ? { message: r.message } : {}) };
    },
    { access: 'staff', right: 'bill.settle' },
  );

  /** Settles the bill with the approved machine payment (DinePOS's own Settle; the amount must still be the bill's). */
  host.route(
    'POST',
    '/charges/:id/complete',
    (req) => {
      const actor = actorOf(req);
      const x = txn(req.params.id ?? '');
      if (x.kind !== 'SALE' || x.status !== 'APPROVED') fail('NOT_APPROVED', 'The machine has not approved this payment.');
      const settleId = stableId(hex(`edc-settle:${x.id}`));
      const bill = host.db.get<{ state: string; total_paise: number }>('SELECT state, total_paise FROM bill WHERE id = ?', x.bill_id) ?? fail('NOT_FOUND', 'Bill not found.');
      const settledHere = host.db.get('SELECT 1 FROM processed_command WHERE command_id = ?', settleId);
      if (!settledHere) {
        if (bill.state === 'settled') fail('ALREADY_SETTLED', 'This bill was settled another way. Reverse the machine payment (Settings › Payment machines) so the guest is not charged twice.');
        if (bill.state !== 'printed' || bill.total_paise !== x.amount_paise) {
          fail('AMOUNT_CHANGED', 'The bill changed after it was sent to the machine. Reverse the machine payment (void) and charge again.', { approvedPaise: x.amount_paise, billPaise: bill.total_paise });
        }
      }
      const m = machine(x.machine_id)!;
      const r = x.result_json ? (JSON.parse(x.result_json) as Partial<TerminalResult>) : null;
      const res = host.executeOnce(settleId, 'Settle', { billId: x.bill_id, tenders: [{ mode: tenderModeOf(r?.paidBy, x.mode), amountPaise: x.amount_paise, ref: referenceOf(m.provider, r) }] }, { actor, orderId: x.order_id });
      host.executeOnce(stableId(hex(`edc-mark:${x.id}`)), 'EdcMarkSettled', { txnId: x.id }, { actor: host.systemActor() });
      return { charge: txnView(txn(x.id)), settle: res.result };
    },
    { access: 'staff', right: 'bill.settle' },
  );

  /**
   * Starts talking to the machine for an attempt made by a command the screen sent itself (EdcStartVoid goes through
   * /v1/commands so the manager-PIN prompt works); does nothing for one already final or running.
   */
  host.route(
    'POST',
    '/charges/:id/drive',
    (req) => {
      const x = txn(req.params.id ?? '');
      if (x.status === 'PENDING') void drive(x.id);
      return txnView(x);
    },
    { access: 'staff', right: 'bill.settle' },
  );

  /** The daily match: every amount sent to a machine and its result, matched with bills. */
  host.route(
    'GET',
    '/report',
    (req) => {
      const day = /^\d{4}-\d{2}-\d{2}$/;
      const from = req.query.from ?? '';
      const to = req.query.to ?? '';
      if (!day.test(from) || !day.test(to)) fail('VALIDATION', 'Dates must be YYYY-MM-DD.');
      const fromMs = Date.parse(`${from}T00:00:00Z`) - 330 * 60_000;
      const toMs = Date.parse(`${to}T00:00:00Z`) - 330 * 60_000 + 86_400_000;
      const rows = host.db.all<TxnRow & { machine: string; voided: number }>(
        `SELECT x.*, m.name AS machine, (SELECT count(*) FROM edc_txn v WHERE v.original_txn_id = x.id AND v.status = 'APPROVED') AS voided
         FROM edc_txn x JOIN edc_machine m ON m.id = x.machine_id WHERE x.started_ms >= ? AND x.started_ms < ? ORDER BY x.started_ms`,
        fromMs,
        toMs,
      );
      const out = rows.map((x) => {
        const res = x.result_json ? (JSON.parse(x.result_json) as Record<string, string>) : {};
        const approved = x.status === 'APPROVED';
        const match = x.kind === 'VOID' ? (approved ? 'Reversed on the machine' : '') : !approved ? '' : x.voided ? 'Reversed (void)' : x.settled ? 'Matched to bill' : 'APPROVED, NOT SETTLED: check';
        return {
          id: x.id,
          at: x.started_ms,
          machine: x.machine,
          kind: x.kind,
          what: x.kind === 'VOID' ? 'Reverse (void)' : x.mode === 'UPI' ? 'UPI' : 'Card',
          status: STATUS_TEXT[x.status] ?? x.status,
          amountPaise: approved ? (x.kind === 'VOID' ? -x.amount_paise : x.amount_paise) : 0,
          billNo: billNoOf(x.bill_id) ?? '',
          message: x.message ?? '',
          approval: [res.approvalCode, res.rrn ? `RRN ${res.rrn}` : '', res.cardLast4 ? `*${res.cardLast4}` : ''].filter(Boolean).join(' '),
          match,
          canReverse: x.kind === 'SALE' && approved && !x.voided && istDay(x.started_ms) === istDay(host.now().getTime()),
        };
      });
      return {
        rows: out,
        approvedTotalPaise: out.reduce((s, r) => s + r.amountPaise, 0),
        notSettled: out.filter((r) => r.match.startsWith('APPROVED, NOT SETTLED')).length,
        unclear: out.filter((r) => r.status.startsWith('Unclear')).length,
      };
    },
    { access: 'staff', right: 'reports.view' },
  );
}
