// HTTP client for the outlet server: GET queries and the command envelope (docs/03-command-api.md).
import { newId, type CommandFailure, type CommandSuccess, type ErrorCode, type OrderSnapshot } from '@dinepos/shared';

export class ApiError extends Error {
  constructor(
    readonly code: ErrorCode | 'NETWORK',
    message: string,
    readonly details?: unknown,
    readonly order?: OrderSnapshot,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface CommandOptions {
  orderId?: string;
  /**
   * A PIN typed with the action itself (Day end asks for it up front). Sent with the first try; a wrong one is
   * thrown as PIN_REQUIRED instead of opening the manager-PIN prompt.
   */
  managerPin?: string;
  expectedVersion?: number;
  /** Reuse an id when the user retries the same action (idempotent replay on the server). */
  commandId?: string;
  /** Network attempts for this command (default: the client's). The offline outbox uses 1 and retries later. */
  attempts?: number;
  /**
   * Send as this staff session instead of the signed-in one (P3-03: a queued command goes out as the captain who
   * made it). A refused session then does not sign the current user out.
   */
  sessionToken?: string | null;
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
  baseUrl: string;
  fetch?: Fetch;
  /** Network attempts per command; the same commandId is reused each time. */
  attempts?: number;
  retryDelayMs?: number;
  timeoutMs?: number;
  /** Staff session token sent as X-User-Session. */
  getToken?: () => string | null;
  /** Called when the server says the session is missing or over (except while signing in). */
  onUnauthenticated?: () => void;
  /** The sign-in is locked (Lock button, here or in another window): show the lock screen, keep the session. */
  onSessionLocked?: () => void;
  /** P2-02: this terminal's device token (sent as `Authorization: Device <token>`). */
  getDeviceToken?: () => string | null;
  /** The server does not know this device (never paired, or revoked): the terminal must pair. */
  onDeviceUnpaired?: () => void;
  /**
   * Asks for a manager PIN when a command answers PIN_REQUIRED. Resolve with the PIN to resend the SAME command,
   * or null to give up (the PIN_REQUIRED error is then thrown).
   */
  requestManagerPin?: (err: ApiError) => Promise<string | null>;
}

export class ApiClient {
  readonly baseUrl: string;
  private readonly fetchImpl: Fetch;
  private readonly attempts: number;
  private readonly retryDelayMs: number;
  private readonly timeoutMs: number;
  private readonly opts: ApiClientOptions;

  constructor(opts: ApiClientOptions) {
    this.opts = opts;
    this.baseUrl = opts.baseUrl.replace(/\/$/, '');
    this.fetchImpl = opts.fetch ?? ((input, init) => fetch(input, init));
    this.attempts = opts.attempts ?? 3;
    this.retryDelayMs = opts.retryDelayMs ?? 400;
    this.timeoutMs = opts.timeoutMs ?? 8_000;
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>(path, { method: 'GET' });
  }

  /** A file (a dish photo) with this device's credentials, for showing as an object URL. */
  async getBlob(path: string): Promise<Blob> {
    const device = this.opts.getDeviceToken?.();
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, { headers: device ? { authorization: `Device ${device}` } : {} });
    } catch {
      throw new ApiError('NETWORK', 'Cannot reach the outlet server.');
    }
    if (!res.ok) throw new ApiError(res.status === 404 ? 'NOT_FOUND' : 'INTERNAL', `Could not load ${path} (HTTP ${res.status}).`);
    return res.blob();
  }

  /** POST/DELETE outside the command envelope (sign-in, sign-out). */
  send<T>(method: 'POST' | 'DELETE', path: string, body?: unknown, headers: Record<string, string> = {}, timeoutMs?: number): Promise<T> {
    return this.request<T>(path, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, undefined, timeoutMs);
  }

  /**
   * Sends one command. Network failures are retried with the SAME commandId, so a lost response can never
   * apply the command twice (the server answers a replay with the original result).
   */
  async command<R = unknown>(type: string, payload: unknown, opts: CommandOptions = {}): Promise<CommandSuccess<R>> {
    const body = JSON.stringify({
      commandId: opts.commandId ?? newId(),
      type,
      ...(opts.orderId ? { orderId: opts.orderId, expectedVersion: opts.expectedVersion } : {}),
      payload,
      createdAt: new Date().toISOString(),
    });
    let managerPin: string | null = opts.managerPin ?? null;
    for (;;) {
      try {
        return await this.sendCommand<R>(body, managerPin, opts);
      } catch (err) {
        // A manager approves by PIN; the same command (same commandId) is sent again with it.
        const askable = err instanceof ApiError && err.code === 'PIN_REQUIRED' && (err.details as { reason?: string } | undefined)?.reason !== 'too_many_tries';
        if (!askable || !this.opts.requestManagerPin || opts.managerPin !== undefined) throw err;
        managerPin = await this.opts.requestManagerPin(err);
        if (managerPin === null) throw err;
      }
    }
  }

  private async sendCommand<R>(body: string, managerPin: string | null, opts: CommandOptions): Promise<CommandSuccess<R>> {
    const headers: Record<string, string> = { 'content-type': 'application/json', ...(managerPin ? { 'x-manager-pin': managerPin } : {}) };
    const attempts = opts.attempts ?? this.attempts;
    let lastNetworkError: ApiError | undefined;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        return await this.request<CommandSuccess<R>>('/v1/commands', { method: 'POST', headers, body }, opts.sessionToken);
      } catch (err) {
        if (!(err instanceof ApiError) || err.code !== 'NETWORK') throw err;
        lastNetworkError = err;
        if (attempt < attempts) await new Promise((r) => setTimeout(r, this.retryDelayMs * attempt));
      }
    }
    throw lastNetworkError!;
  }

  /** `sessionToken`: undefined = the signed-in session; otherwise exactly this one (null = none). */
  private async request<T>(path: string, init: RequestInit, sessionToken?: string | null, timeoutMs = this.timeoutMs): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res: Response;
    try {
      const token = sessionToken === undefined ? this.opts.getToken?.() : sessionToken;
      const device = this.opts.getDeviceToken?.();
      const headers = {
        ...(init.headers as Record<string, string> | undefined),
        ...(token ? { 'x-user-session': token } : {}),
        ...(device ? { authorization: `Device ${device}` } : {}),
      };
      res = await this.fetchImpl(`${this.baseUrl}${path}`, { ...init, headers, signal: ctrl.signal });
    } catch {
      clearTimeout(timer);
      throw new ApiError('NETWORK', 'Cannot reach the outlet server. On the master PC, open “DinePOS Server” from the Start menu; on a billing terminal, check the network and the server address in Settings.');
    }
    if (res.status === 204) {
      clearTimeout(timer);
      return undefined as T;
    }
    let json: unknown;
    try {
      // still under the timeout: a reply whose body never finishes must not hang the caller
      json = await res.json();
    } catch {
      throw new ApiError(ctrl.signal.aborted ? 'NETWORK' : 'INTERNAL', ctrl.signal.aborted ? 'The outlet server stopped answering. Try again.' : `The server sent an unreadable answer (HTTP ${res.status}).`);
    } finally {
      clearTimeout(timer);
    }
    if (res.ok) return json as T;
    const fail = json as Partial<CommandFailure>;
    if (fail.error?.code === 'UNAUTHENTICATED' && (fail.error.details as { reason?: string } | undefined)?.reason === 'device_not_paired') this.opts.onDeviceUnpaired?.();
    else if (fail.error?.code === 'UNAUTHENTICATED' && (fail.error.details as { sessionLocked?: boolean } | undefined)?.sessionLocked && sessionToken === undefined) this.opts.onSessionLocked?.();
    else if (fail.error?.code === 'UNAUTHENTICATED' && path !== '/v1/sessions' && path !== '/v1/session/unlock' && sessionToken === undefined) this.opts.onUnauthenticated?.();
    throw new ApiError(fail.error?.code ?? 'INTERNAL', fail.error?.message ?? `Request failed (HTTP ${res.status}).`, fail.error?.details, fail.order);
  }
}
