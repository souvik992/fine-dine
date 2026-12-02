import { DEFAULT_ONLINE_SETTINGS } from '@dinepos/shared';
import { describe, expect, it } from 'vitest';
import { getConfig } from '../core/outlet-config.js';
import { denyAll, useHarness } from '../testing/command-harness.js';

// Online orders bar: stop or start selling on one channel (Website, App, Swiggy, Zomato) without opening Settings.
describe('SetChannelSelling', () => {
  const h = useHarness();
  const channels = () => getConfig(h.db)['online.settings'].channels;

  it('keeps the existing channels on and Ownly off by default', () => {
    expect(DEFAULT_ONLINE_SETTINGS.channels).toEqual({ app: true, website: true, swiggy: true, zomato: true, ownly: false });
    expect(channels()).toEqual(DEFAULT_ONLINE_SETTINGS.channels);
  });

  it('switches one channel off and on again, keeps the other settings, and tells the hub (config.changed)', () => {
    const before = getConfig(h.db)['online.settings'];
    expect(h.run('SetChannelSelling', { channel: 'swiggy', on: false }).result).toEqual({ channel: 'swiggy', on: false, changed: true });
    expect(channels()).toEqual({ ...DEFAULT_ONLINE_SETTINGS.channels, swiggy: false });
    expect({ ...getConfig(h.db)['online.settings'], channels: before.channels }).toEqual(before);
    expect(h.count('audit_event', "action = 'online.channel'")).toBe(1);
    expect(h.count('event_log', "event = 'config.changed'")).toBe(1);
    h.run('SetChannelSelling', { channel: 'swiggy', on: true });
    expect(channels().swiggy).toBe(true);
  });

  it('no change when it is already so', () => {
    expect(h.run('SetChannelSelling', { channel: 'zomato', on: true }).result).toEqual({ channel: 'zomato', on: true, changed: false });
    expect(h.count('audit_event', "action = 'online.channel'")).toBe(0);
  });

  it('needs the right to switch dishes off (menu.stock), not the owner’s settings right', () => {
    expect(h.fail('SetChannelSelling', { channel: 'app', on: false }, 'FORBIDDEN', { rights: denyAll }).details).toEqual({ right: 'menu.stock' });
    h.fail('SetChannelSelling', { channel: 'pos', on: false }, 'VALIDATION');
  });
});
