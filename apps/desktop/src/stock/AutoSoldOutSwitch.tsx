import type { OutletConfig } from '@dinepos/shared';
import { useQuery } from '@tanstack/react-query';
import { PackageX } from 'lucide-react';
import { useApp } from '../app-context.js';
import { ErrorText, SwitchRow, useSave } from '../settings/common.js';

/**
 * Stock › Materials: turn dishes off on every channel (POS, captain, website, app, Swiggy, Zomato) while a material in
 * their recipe is at zero, and back on when stock is added (`stock.autoSoldOut`). Changing it needs the admin right.
 */
export function AutoSoldOutSwitch() {
  const { api, can } = useApp();
  const config = useQuery({ queryKey: ['config'], queryFn: () => api.get<OutletConfig>('/v1/config') });
  const { save, busy, error } = useSave();
  if (!config.data) return null;
  const on = config.data['stock.autoSoldOut'];
  const admin = can('admin');
  return (
    <section className="mb-4 rounded-2xl border border-border bg-card px-5" aria-label="Out of stock dishes">
      <SwitchRow
        checked={on}
        onChange={(v) => {
          if (admin && !busy) void save('SetConfig', { values: { 'stock.autoSoldOut': v } });
        }}
        icon={<PackageX className="h-5 w-5 shrink-0 text-muted-foreground" />}
        label="Turn dishes off when stock runs out"
        hint={
          (on
            ? 'On: a dish goes off on every channel (POS, captain, website, app, Swiggy, Zomato) as soon as a material in its recipe reaches zero, and comes back on by itself when stock is added.'
            : 'Off: stock never turns dishes off; mark them sold out by hand in Menu on/off.') + (admin ? '' : ' Only an admin can change this.')
        }
      />
      <ErrorText error={error} />
    </section>
  );
}
