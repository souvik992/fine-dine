import { createPublicKey, verify } from 'node:crypto';
import { ADDON_TRUST_KEYS } from '@dinepos/shared';

declare const __DINEPOS_UPDATE_ORIGIN__: string | undefined;
export const UPDATE_ORIGIN = typeof __DINEPOS_UPDATE_ORIGIN__ === 'string' ? __DINEPOS_UPDATE_ORIGIN__ : 'https://cloud-3-6-30-45.sslip.io';
export const UPDATE_PATH = '/v1/desktop-updates/windows-x64';
export const MAX_NOTES = 1800;
const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;

export interface UpdateRelease {
  version: string;
  size: number;
  sha256: string;
  notes: string;
  signature: string;
}

export function newerVersion(candidate: string, installed: string): boolean {
  const next = VERSION.exec(candidate), current = VERSION.exec(installed);
  if (!next || !current) return false;
  for (let i = 1; i <= 3; i++) {
    const difference = Number(next[i]) - Number(current[i]);
    if (difference) return difference > 0;
  }
  return false;
}

/** Keep this signature payload aligned with the publisher and the hub. */
export function updatePayload(release: Omit<UpdateRelease, 'signature'>): string {
  return JSON.stringify(['dinepos-desktop-update-v1', 'windows-x64', release.version, release.size, release.sha256, release.notes]);
}

export function verifiedUpdate(value: unknown, publicKey = ADDON_TRUST_KEYS['dinepos-addons-2026']!): UpdateRelease | null {
  if (!value || typeof value !== 'object') return null;
  const r = value as Partial<UpdateRelease>;
  const { version, size, sha256, notes, signature } = r;
  if (typeof version !== 'string' || !VERSION.test(version) || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > 500_000_000
    || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256) || typeof notes !== 'string' || !notes.trim() || notes.length > MAX_NOTES
    || typeof signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(signature)) return null;
  const release = { version, size, sha256, notes, signature };
  const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
  return verify(null, Buffer.from(updatePayload(release)), key, Buffer.from(signature, 'base64')) ? release : null;
}
