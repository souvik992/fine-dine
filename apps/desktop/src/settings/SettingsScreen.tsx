import type { Right } from '@dinepos/shared';
import { ArrowLeft, ChefHat, ClipboardList, ChevronRight, CloudUpload, DatabaseBackup, KeyRound, LayoutGrid, MapPin, MapPinned, MonitorSmartphone, Printer, Puzzle, ShoppingBag, ReceiptText, Server, Store, Ticket, Users, UtensilsCrossed } from 'lucide-react';
import { useState, type ComponentType } from 'react';
import { useApp } from '../app-context.js';
import { serverBridge, useMainComputer } from '../desktop-bridge.js';
import { ServerPanel } from '../server/ServerPanel.js';
import { UserBadge } from '../components/UserBadge.js';
import { BackupSettings } from './BackupSettings.js';
import { BillDesignSettings } from './BillDesignSettings.js';
import { CouponSettings } from './CouponSettings.js';
import { DeviceSettings } from './DeviceSettings.js';
import { FloorSettings } from './FloorSettings.js';
import { KitchenSettings } from './KitchenSettings.js';
import { KotDesignSettings } from './KotDesignSettings.js';
import { PrinterSettings } from './PrinterSettings.js';
import { MenuSettings } from './MenuSettings.js';
import { OutletSettings } from './OutletSettings.js';
import { CaptainSections } from './CaptainSections.js';
import { CloudSyncSettings } from './CloudSyncSettings.js';
import { LicenceSettings } from './LicenceSettings.js';
import { OnlineSettings } from './OnlineSettings.js';
import { StaffSettings } from './StaffSettings.js';
import { TerminalSettings } from './TerminalSettings.js';
import { AddonsSettings } from './AddonsSettings.js';
import { AddonView, useAddonRegistrations } from '../addons/runtime.js';

type SectionKey = 'outlet' | 'bill' | 'kot' | 'backups' | 'devices' | 'floor' | 'menu' | 'kitchen' | 'printers' | 'coupons' | 'staff' | 'sections' | 'licence' | 'online' | 'serviceability' | 'sync' | 'addons' | 'server' | 'terminal' | `addon:${string}`;

const SECTIONS: Array<{ key: SectionKey; label: string; hint: string; icon: ComponentType<{ className?: string }>; right: Right | null }> = [
  { key: 'outlet', label: 'Outlet & bills', hint: 'Name, GSTIN, bill number, round-off, UPI', icon: Store, right: 'admin' },
  { key: 'menu', label: 'Menu', hint: 'Categories, items, options and add-ons', icon: UtensilsCrossed, right: 'admin' },
  { key: 'floor', label: 'Floor & tables', hint: 'Areas, tables and the floor layout', icon: LayoutGrid, right: 'admin' },
  { key: 'bill', label: 'Bill design', hint: 'Bill template, logo, what the bill shows, footer, preview', icon: ReceiptText, right: 'admin' },
  { key: 'kot', label: 'KOT design', hint: 'Kitchen ticket template and choices, preview', icon: ClipboardList, right: 'admin' },
  { key: 'kitchen', label: 'Kitchen', hint: 'Stations and kitchen screens', icon: ChefHat, right: 'admin' },
  { key: 'coupons', label: 'Coupons', hint: 'Coupon codes and offers for bills', icon: Ticket, right: 'admin' },
  { key: 'printers', label: 'Printers', hint: 'USB, Wi-Fi and Bluetooth printers, tests, cash drawer', icon: Printer, right: 'admin' },
  { key: 'online', label: 'Online orders', hint: 'Order hub, channels and menu sync, accepting, printing', icon: ShoppingBag, right: 'admin' },
  { key: 'serviceability', label: 'Serviceability', hint: 'Delivery areas and charges, store location, hours', icon: MapPin, right: 'admin' },
  { key: 'staff', label: 'Staff & roles', hint: 'People, PINs, rights and discount limits', icon: Users, right: 'users.manage' },
  { key: 'sections', label: 'Captain', hint: 'Who looks after which areas and tables', icon: MapPinned, right: 'staff.sections' },
  { key: 'backups', label: 'Backups', hint: 'Every 15 minutes; copy folder; restore', icon: DatabaseBackup, right: 'admin' },
  { key: 'devices', label: 'Devices', hint: 'Pair terminals and phones; revoke', icon: MonitorSmartphone, right: 'admin' },
  { key: 'sync', label: 'Cloud sync', hint: 'Sales to the cloud, licence renewals, devices from anywhere', icon: CloudUpload, right: 'admin' },
  { key: 'licence', label: 'Licence', hint: 'Key, end date, seats; this PC’s hardware id', icon: KeyRound, right: 'admin' },
  { key: 'addons', label: 'Add-ons', hint: 'Installed add-ons and whether each is on', icon: Puzzle, right: 'admin' },
  // P2-17: only on the main computer, where DinePOS runs the outlet server
  { key: 'server', label: 'Server', hint: 'This PC runs the outlet server: status, addresses, QR codes, log', icon: Server, right: 'admin' },
  { key: 'terminal', label: 'This terminal', hint: 'Outlet server address', icon: MonitorSmartphone, right: null },
];

/** Settings (like Tiffin POS): one section at a time, each shown only to roles that may change it. */
export function SettingsScreen({ onBack, initial }: { onBack: () => void; initial?: string }) {
  const { session, can } = useApp();
  // P5-01: add-ons' own settings sections, after DinePOS's
  const addonRegs = useAddonRegistrations();
  const addonSections = addonRegs.flatMap(([id, r]) => (r.settings ? [{ key: `addon:${id}` as SectionKey, label: r.settings.label, hint: r.settings.hint ?? 'Add-on', icon: Puzzle, right: r.settings.right ?? 'admin' }] : []));
  // DinePOS's sections in setup order, then add-ons', and This terminal last (anybody may open it, signed in or not)
  const all = [...SECTIONS.slice(0, -1), ...addonSections, SECTIONS[SECTIONS.length - 1]!];
  const mainComputer = useMainComputer();
  const visible = all.filter((s) => (s.key !== 'server' || mainComputer) && (s.right === null || (session && can(s.right))));
  const [active, setActive] = useState<SectionKey>(visible.find((s) => s.key === initial)?.key ?? (visible.find((s) => s.key !== 'terminal') ?? visible[0]!).key);
  const current = visible.find((s) => s.key === active) ?? visible[0]!;
  // a phone shows the list of sections, then the chosen one full screen ("All settings" goes back); wider screens both
  const [listOnPhone, setListOnPhone] = useState(initial === undefined);

  return (
    <div className="flex h-full flex-col">
      <header className="appbar short:min-h-12">
        {/* a phone: the arrow goes back to the list from a section, and to the floor from the list */}
        <button className="btn h-10 w-10 px-0 md:hidden" onClick={listOnPhone ? onBack : () => setListOnPhone(true)} aria-label={listOnPhone ? 'Back' : 'All settings'}>
          <ArrowLeft className="h-5 w-5" />
        </button>
        <button className="btn max-md:hidden" onClick={onBack}>
          <ArrowLeft className="h-5 w-5" /> Tables
        </button>
        <h1 className="min-w-0 truncate font-display text-xl font-semibold md:ml-1">
          <span className={listOnPhone ? '' : 'max-md:hidden'}>Settings</span>
          <span className={listOnPhone ? 'hidden' : 'md:hidden'}>{current.label}</span>
        </h1>
        <div className="ml-auto hidden sm:block [&_.text-muted-foreground]:text-primary-foreground/80">
          <UserBadge />
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav className={`w-full shrink-0 flex-col gap-1 overflow-y-auto border-border bg-background px-3 py-3 md:flex md:w-60 md:border-r md:py-4 ${listOnPhone ? 'flex' : 'hidden'}`} aria-label="Settings sections">
          {visible.map(({ key, label, hint, icon: Icon }) => {
            const on = key === current.key;
            const terminal = key === 'terminal';
            return (
              <button
                key={key}
                onClick={() => {
                  setActive(key);
                  setListOnPhone(false);
                }}
                aria-current={on ? 'page' : undefined}
                title={hint}
                className={`group flex w-full shrink-0 items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors ${terminal ? 'mt-2 border-t border-border pt-3 max-md:rounded-t-none' : ''} ${
                  on ? 'bg-primary/10 text-primary' : 'text-foreground hover:bg-secondary'
                }`}
              >
                {/* the icon on a soft square; the chosen section's square is filled with the brand colour */}
                <span
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors md:h-8 md:w-8 ${
                    on ? 'bg-primary text-primary-foreground shadow-sm' : 'bg-secondary text-foreground group-hover:bg-card'
                  }`}
                >
                  <Icon className="h-5 w-5 md:h-[18px] md:w-[18px]" />
                </span>
                <span className={`min-w-0 flex-1 truncate text-[15px] md:text-sm font-bold`}>{label}</span>
                <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground md:hidden" aria-hidden />
              </button>
            );
          })}
        </nav>
        {/* a phone: form fields side by side on a PC stack in one column */}
        <main className={`settings-page min-w-0 flex-1 overflow-y-auto bg-background px-4 py-4 md:block md:px-8 md:py-6 max-md:[&_.grid]:!grid-cols-1 ${listOnPhone ? 'hidden' : 'block'}`}>
          {current.key === 'outlet' ? <OutletSettings /> : null}
          {current.key === 'bill' ? <BillDesignSettings /> : null}
          {current.key === 'kot' ? <KotDesignSettings /> : null}
          {current.key === 'coupons' ? <CouponSettings /> : null}
          {current.key === 'backups' ? <BackupSettings /> : null}
          {current.key === 'devices' ? <DeviceSettings /> : null}
          {current.key === 'floor' ? <FloorSettings /> : null}
          {current.key === 'menu' ? <MenuSettings /> : null}
          {current.key === 'kitchen' ? <KitchenSettings /> : null}
          {current.key === 'printers' ? <PrinterSettings /> : null}
          {current.key === 'staff' ? <StaffSettings /> : null}
          {current.key === 'sections' ? <CaptainSections /> : null}
          {current.key === 'licence' ? <LicenceSettings /> : null}
          {current.key === 'online' ? <OnlineSettings key="orders" part="orders" /> : null}
          {current.key === 'serviceability' ? <OnlineSettings key="serviceability" part="serviceability" /> : null}
          {current.key === 'sync' ? <CloudSyncSettings /> : null}
          {current.key === 'addons' ? <AddonsSettings /> : null}
          {current.key.startsWith('addon:')
            ? addonRegs
                .filter(([id, r]) => `addon:${id}` === current.key && r.settings)
                .map(([id, r]) => <AddonView key={id} id={id} reg={r} Comp={r.settings!.Screen} nav={{ openOrder: () => onBack(), back: onBack }} />)
            : null}
          {current.key === 'server' && serverBridge() ? <ServerPanel bridge={serverBridge()!} embedded /> : null}
          {current.key === 'terminal' ? <TerminalSettings onSaved={onBack} /> : null}
        </main>
      </div>
    </div>
  );
}
