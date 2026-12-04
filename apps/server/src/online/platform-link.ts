// Swiggy / Zomato / Ownly set-up from the POS (Settings › Online orders › Channels › Setup). The outlet's links live on
// the order hub (posinext-cloud hub/src/urbanpiper.ts `/v1/pos/urbanpiper`, hub/src/ownly.ts `/v1/pos/ownly`); the
// server only passes the owner's details on with the outlet's device key and returns what the hub says. Nothing is
// written here, and Ownly's keys are never kept or sent back.
import { ownlyLinkInputSchema, platformLinkInputSchema, type OwnlyLinkView, type PlatformLinkView } from '@dinepos/shared';
import { PosError } from '../core/errors.js';
import type { Db } from '../db/connection.js';
import { linkRow } from './online-support.js';

export interface PlatformSendResult {
  ok: boolean;
  message: string;
  /** Menu only: what Swiggy and Zomato may refuse or hide. */
  warnings?: string[];
}

export class PlatformLink {
  constructor(private readonly db: Db, private readonly fetcher: typeof fetch = (input, init) => fetch(input, init)) {}

  view(): Promise<PlatformLinkView> {
    return this.call<PlatformLinkView>('GET', '/v1/pos/urbanpiper');
  }

  save(input: unknown): Promise<PlatformLinkView> {
    return this.call<PlatformLinkView>('PUT', '/v1/pos/urbanpiper', checked(platformLinkInputSchema, input));
  }

  /** Step 1: the outlet's details to UrbanPiper (it answers in the background; see the activity). */
  sendStore(): Promise<PlatformSendResult> {
    return this.call<PlatformSendResult>('POST', '/v1/pos/urbanpiper/store');
  }

  /** Step 2, once the store is accepted: the menu. Later menu changes follow by themselves. */
  sendMenu(): Promise<PlatformSendResult> {
    return this.call<PlatformSendResult>('POST', '/v1/pos/urbanpiper/menu');
  }

  /** Ownly: the outlet's link (never the keys). */
  ownlyView(): Promise<OwnlyLinkView> {
    return this.call<OwnlyLinkView>('GET', '/v1/pos/ownly');
  }

  /** Ownly: the restaurant ID and the keys from Ownly (empty keys keep the saved ones). */
  ownlySave(input: unknown): Promise<OwnlyLinkView> {
    return this.call<OwnlyLinkView>('PUT', '/v1/pos/ownly', checked(ownlyLinkInputSchema, input));
  }

  /** Ownly: send the menu again. */
  ownlyRepublish(): Promise<OwnlyLinkView> {
    return this.call<OwnlyLinkView>('POST', '/v1/pos/ownly/menu');
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const link = linkRow(this.db);
    if (!link.hub_url || !link.device_key) throw new PosError('INVALID_STATE', 'Connect to the order hub first (Settings › Online orders).');
    let res: Response;
    try {
      res = await this.fetcher(`${link.hub_url.replace(/\/+$/, '')}${path}`, {
        method,
        headers: { authorization: `Bearer ${link.device_key}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new PosError('INTERNAL', 'The order hub could not be reached. Check the internet and try again.', undefined, 503);
    }
    const json = (await res.json().catch(() => null)) as { error?: { message?: string; details?: { fields?: Record<string, string> } } } | null;
    if (res.ok) return json as T;
    const msg = json?.error?.message ?? `The order hub answered ${res.status}.`;
    if (res.status === 401) throw new PosError('INVALID_STATE', 'The order hub no longer knows this outlet. Connect it again in Settings › Online orders.');
    if (res.status === 400) throw new PosError('VALIDATION', msg, { field: Object.keys(json?.error?.details?.fields ?? {})[0] ?? null });
    if (res.status === 409 || res.status === 404) throw new PosError('INVALID_STATE', msg);
    if (res.status === 429) throw new PosError('RATE_LIMITED', msg);
    throw new PosError('INTERNAL', msg, undefined, 502);
  }
}

function checked<T>(schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: { issues: Array<{ message: string; path: PropertyKey[] }> } } }, input: unknown): T {
  const p = schema.safeParse(input);
  if (p.success) return p.data;
  const issue = p.error.issues[0]!;
  throw new PosError('VALIDATION', issue.message, { field: issue.path.map(String).join('.') });
}
