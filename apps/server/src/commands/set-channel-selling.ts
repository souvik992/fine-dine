import { setChannelSellingSchema } from '@dinepos/shared';
import { defineCommand } from '../core/command-handler.js';
import { getConfig, setConfigValue } from '../core/outlet-config.js';

/**
 * Online orders bar: stop or start selling on one channel (Website, App, Swiggy, Zomato). Changes only that switch in
 * `online.settings`; the connector sends it to the hub on `config.changed` (the hub then turns the Swiggy / Zomato
 * store off or on through UrbanPiper). Managers may do it during service, like Menu on/off.
 */
export const setChannelSelling = defineCommand({
  type: 'SetChannelSelling',
  schema: setChannelSellingSchema,
  right: 'menu.stock',
  needsOrder: false,
  allowWhenDayClosed: true,
  apply(ctx, p) {
    const settings = getConfig(ctx.db)['online.settings'];
    if (settings.channels[p.channel] === p.on) return { result: { channel: p.channel, on: p.on, changed: false } };
    setConfigValue(ctx.db, 'online.settings', { ...settings, channels: { ...settings.channels, [p.channel]: p.on } });
    ctx.audit({ entity: 'config', entityId: 'online.settings', action: 'online.channel', before: { channel: p.channel, on: !p.on }, after: { channel: p.channel, on: p.on } });
    ctx.emit('system', 'config.changed', { keys: ['online.settings'] });
    return { result: { channel: p.channel, on: p.on, changed: true } };
  },
});
