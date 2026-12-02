import { renewLicenceSchema } from '@dinepos/shared';
import { defineCommand } from '../core/command-handler.js';
import { PosError } from '../core/errors.js';
import { checkedKey, storeLicenceKey } from '../licence/install.js';
import { compareCloudIssue } from '../licence/licence.js';

/**
 * Internal (P4-05): a licence key the vendor put on the hub, fetched by the sync agent. Installed like InstallLicence,
 * when it extends the licence or replaces an older cloud key for the same outlet.
 */
export const renewLicence = defineCommand({
  type: 'RenewLicence',
  schema: renewLicenceSchema,
  right: null,
  needsOrder: false,
  allowWhenDayClosed: true,
  internal: true,
  apply(ctx, p) {
    const key = p.key.replace(/\s+/g, '');
    const current = ctx.db.prepare('SELECT licence_key FROM licence WHERE id = 1').pluck().get() as string | null;
    if (current === key) return { result: { status: 'already installed' } };
    const checked = checkedKey(ctx, key);
    const verified = current ? ctx.licence.verify(current) : null;
    if (verified?.ok) {
      const issued = compareCloudIssue(checked.payload, verified.payload);
      if (issued < 0) throw new PosError('INVALID_STATE', 'The hub has an older licence for this outlet.');
      if (issued === 0 && Date.parse(checked.payload.expiresAt) <= Date.parse(verified.payload.expiresAt)) {
        throw new PosError('INVALID_STATE', `The key on the hub ends on ${checked.payload.expiresAt.slice(0, 10)}, not later than the key installed here.`, { expiresAt: checked.payload.expiresAt });
      }
    }
    return { result: { status: 'renewed', ...storeLicenceKey(ctx, key, checked, 'licence.renew') } };
  },
});
