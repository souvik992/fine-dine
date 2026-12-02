import { installLicenceSchema, saveOnlineLinkSchema } from '@dinepos/shared';
import { z } from 'zod';
import { defineCommand } from '../core/command-handler.js';
import { licenceAccount, requireLicenceEmail } from '../licence/account.js';
import { checkedKey, storeLicenceKey } from '../licence/install.js';
import { compareCloudIssue } from '../licence/licence.js';
import { saveOnlineLink } from './save-online-link.js';

export const activateLicence = defineCommand({
  type: 'ActivateLicence',
  schema: installLicenceSchema.extend({
    email: z.email().max(254),
    link: saveOnlineLinkSchema.optional(),
  }),
  right: 'admin',
  needsOrder: false,
  allowWhenDayClosed: true,
  internal: true,
  apply(ctx, { email, key, link }) {
    requireLicenceEmail(licenceAccount(ctx.db), email);
    const checked = checkedKey(ctx, key);
    const current = ctx.db.prepare('SELECT licence_key FROM licence WHERE id = 1').pluck().get() as string | null;
    const verified = current ? ctx.licence.verify(current) : null;
    const older = verified?.ok && compareCloudIssue(checked.payload, verified.payload) < 0;
    ctx.db.prepare('UPDATE licence SET account_email = ?, account_cloud_url = coalesce(?, account_cloud_url), account_device_key = coalesce(?, account_device_key) WHERE id = 1')
      .run(email, link?.hubUrl ?? null, link?.deviceKey ?? null);
    if (!older) storeLicenceKey(ctx, key, checked, 'licence.install');
    else ctx.emit('system', 'licence.changed', { state: ctx.licence.status(ctx.db, ctx.now).state });

    const linked = ctx.db.prepare('SELECT 1 FROM online_link WHERE id = 1 AND hub_url IS NOT NULL AND device_key IS NOT NULL').get();
    if (link && !linked) saveOnlineLink.apply(ctx, link, null);
  },
});
