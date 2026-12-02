import type { LicenceAccountInfo } from '@dinepos/shared';
import { PosError } from '../core/errors.js';
import type { Db } from '../db/connection.js';

export interface LicenceAccountRow {
  account_email: string | null;
  account_cloud_url: string | null;
  account_device_key: string | null;
  free_request_email: string | null;
  free_request_ticket: number | null;
}

export function licenceAccount(db: Db): LicenceAccountRow {
  return db.prepare('SELECT account_email, account_cloud_url, account_device_key, free_request_email, free_request_ticket FROM licence WHERE id = 1').get() as LicenceAccountRow;
}

export function accountInfo(db: Db): LicenceAccountInfo {
  const row = licenceAccount(db);
  const hasRequest = row.free_request_email !== null && (!row.account_email || row.free_request_email === row.account_email);
  return {
    email: row.account_email,
    canRefresh: Boolean(row.account_cloud_url && row.account_device_key),
    freeRequest: hasRequest ? { ticket: row.free_request_ticket } : null,
  };
}

export function requireLicenceEmail(account: LicenceAccountRow, email: string): void {
  if (account.account_email && account.account_email !== email) {
    throw new PosError('INVALID_STATE', 'Use the DinePOS account already linked to this PC.');
  }
}
