import { formatINR, MENU_CHANNELS, type OwnlyLinkView, type PlatformLinkView, type UrbanPiperPlatform, MENU_CHANNEL_NAME, parseRupees, type ChannelSync, type OnlineSettings as Settings, type OnlineStatus, type OutletConfig, type SalesChannel, type Serviceability } from '@dinepos/shared';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Link2, Plus, Settings2, SlidersHorizontal, Trash2, Unlink } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ApiError } from '../api/client.js';
import { useApp } from '../app-context.js';
import { ChannelLogo } from '../online/ChannelBadge.js';
import { ErrorText, Field, SectionHeader, SwitchRow, useSave } from './common.js';
import { MenuSyncDialog } from './MenuSyncDialog.js';
import { MapAreasEditor, PincodeAreasEditor, type DrawingArea } from './DeliveryAreas.js';
import { OWNLY_QUERY, ownlySetUp, OwnlySetupDialog } from './OwnlySetupDialog.js';
import { PLATFORM_QUERY, platformSetUp, PlatformSetupDialog } from './PlatformSetupDialog.js';
import { AREA_COLOURS, StoreLocationMap, type MapMarker } from './StoreLocationMap.js';

/** Settings › Serviceability › Delivery: how the store decides where it delivers. */
const DELIVERY_MODES: Array<[Serviceability['mode'], string, string]> = [
  ['km', 'By distance (km)', 'Charges by road distance from the store, in bands.'],
  ['areas', 'By map area', 'Draw the areas you deliver to on the map; each has its own charges.'],
  ['pincodes', 'By PIN code', 'List the PIN codes you deliver to; each list has its own charges.'],
];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const rupees = (paise: number) => String(paise / 100);
const FEE_GST: Array<[number | null, string]> = [
  [null, 'Not set: no delivery or packaging charges'],
  [0, '0% (exempt)'],
  [500, '5%'],
  [1200, '12%'],
  [1800, '18%'],
];

/**
 * Online orders (P4-06): the link to the order hub, and what the outlet publishes there — accepting, channels,
 * pickup/delivery, payments, the GST on charges, delivery bands, pickup, packaging and opening hours.
 */
export function OnlineSettings({ part = 'orders' }: { part?: 'orders' | 'serviceability' }) {
  const { api } = useApp();
  const qc = useQueryClient();
  const config = useQuery({ queryKey: ['config'], queryFn: () => api.get<OutletConfig>('/v1/config') });
  const status = useQuery({ queryKey: ['online'], queryFn: () => api.get<OnlineStatus>('/v1/online'), refetchInterval: 10_000 });
  const [draft, setDraft] = useState<Settings | null>(null);
  const { save, busy, error, setError } = useSave();
  const [saved, setSaved] = useState(false);
  const [link, setLink] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [pairing, setPairing] = useState(false);
  const [syncing, setSyncing] = useState<SalesChannel | null>(null);
  /** Delivery by map area: the area whose corners can be dragged, and a new area being drawn. */
  const [selectedArea, setSelectedArea] = useState<number | null>(null);
  const [drawing, setDrawing] = useState<DrawingArea | null>(null);
  // Delivery by PIN code: each PIN code's centre on the map (the outlet server looks it up once and keeps it)
  const pinSvc = (draft ?? config.data?.['online.settings'])?.serviceability;
  const pinList = pinSvc?.mode === 'pincodes' ? [...new Set(pinSvc.pincodeAreas.flatMap((a) => a.pincodes))] : [];
  const pinPlaces = useQueries({
    queries: pinList.map((pin) => ({
      queryKey: ['pincode-place', pin],
      queryFn: () => api.get<{ pincode: string; place: { name: string; lat: number; lng: number } | null }>(`/v1/maps/pincodes/${pin}`),
      staleTime: Infinity,
      retry: false,
    })),
  });
  const [settingUp, setSettingUp] = useState<UrbanPiperPlatform | 'ownly' | null>(null);
  // Swiggy / Zomato set-up at the hub (P6-07), for the Setup buttons' tick; only once connected
  const platforms = useQuery({ queryKey: PLATFORM_QUERY, queryFn: () => api.get<PlatformLinkView>('/v1/online/platforms'), enabled: status.data?.paired === true, retry: false });
  const ownlyLink = useQuery({ queryKey: OWNLY_QUERY, queryFn: () => api.get<OwnlyLinkView>('/v1/online/ownly'), enabled: status.data?.paired === true, retry: false });
  if (!config.data) return <p className="text-muted-foreground">Loading…</p>;
  const s = draft ?? config.data['online.settings'];
  const set = (patch: Partial<Settings>) => {
    setSaved(false);
    setDraft({ ...s, ...patch });
  };
  const svc = s.serviceability;
  const setSvc = (patch: Partial<Serviceability>) => set({ serviceability: { ...svc, ...patch } });
  const money = (v: string) => {
    try {
      return parseRupees(v || '0');
    } catch {
      return 0;
    }
  };

  const pair = async () => {
    setPairing(true);
    setLinkError(null);
    try {
      await api.send('POST', '/v1/online/pair', { link: link.trim() });
      setLink('');
      await qc.invalidateQueries({ queryKey: ['online'] });
    } catch (e) {
      setLinkError(e instanceof ApiError ? e.message : 'Could not reach the outlet server.');
    } finally {
      setPairing(false);
    }
  };

  const placeOf = new Map(pinList.map((pin, i) => [pin, pinPlaces[i]?.data?.place ?? null]));
  const pinMarkers: MapMarker[] =
    svc.mode === 'pincodes'
      ? svc.pincodeAreas.flatMap((a, i) => a.pincodes.flatMap((pin) => {
          const at = placeOf.get(pin);
          return at ? [{ lat: at.lat, lng: at.lng, label: pin, colour: AREA_COLOURS[i % AREA_COLOURS.length]! }] : [];
        }))
      : [];
  const notOnMap = pinList.filter((pin, i) => pinPlaces[i]?.isSuccess && !pinPlaces[i]?.data?.place);
  const findingPins = pinPlaces.some((q) => q.isLoading);
  const st = status.data;
  const orders = part === 'orders';
  return (
    <div className="max-w-4xl">
      {orders ? (
        <SectionHeader title="Online orders" subtitle="Orders from your website, app, Swiggy, Zomato and Ownly arrive through the order hub. Set delivery areas, charges and hours in Serviceability." />
      ) : (
        <SectionHeader title="Serviceability" subtitle="Set delivery bands and pickup for your website and app, plus the store location and online opening hours." />
      )}

      {orders ? (
      <div className="mb-8 rounded-xl border border-border bg-card p-4" data-testid="hub-link">
        {st?.paired ? (
          <div className="flex items-center gap-3">
            <Link2 className="h-5 w-5 text-ok" />
            <div className="flex-1">
              <p className="font-semibold">Connected to {st.store?.name ?? 'the order hub'}</p>
              <p className="text-sm text-muted-foreground">
                {st.hubUrl} · {st.connection === 'connected' ? 'live' : st.connection} {st.lastError ? `· ${st.lastError}` : ''} · menu version {st.menuVersion}
              </p>
            </div>
            <button className="btn" disabled={busy} onClick={() => void save('UnlinkOnlineHub', {})}>
              <Unlink className="h-4 w-4" /> Disconnect
            </button>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void pair();
            }}
          >
            <Field label="Connection link from the order hub" hint="On the hub’s admin page: your store › Pair a POS. It looks like https://orders.example.in/connect/ABCD-EFGH and works once.">
              <input className="input" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…/connect/…" aria-label="Connection link" />
            </Field>
            <ErrorText error={linkError} />
            <button type="submit" className="btn btn-primary mt-2" disabled={pairing || !link.trim()}>
              <Link2 className="h-4 w-4" /> Connect
            </button>
          </form>
        )}
      </div>
      ) : null}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          void save('SetConfig', { values: { 'online.settings': s } }).then((ok) => {
            if (ok) {
              setDraft(null);
              setSaved(true);
            }
          });
        }}
      >
        {orders ? (
        <>
        <SettingsCard title="Online orders">
          <SwitchRow checked={s.enabled} onChange={(v) => set({ enabled: v })} label="Take online orders" hint="Off: the hub shows the restaurant as closed online." />
          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <p className="font-semibold">Kitchen time for delivery orders</p>
              <p className="text-sm text-muted-foreground">How long the kitchen needs before a rider can take the order.</p>
            </div>
            <div className="flex items-center gap-2">
              <input className="input h-10 w-20 text-right" inputMode="numeric" value={s.prepMinutes} onChange={(e) => set({ prepMinutes: Math.min(180, Math.max(1, Number(e.target.value) || 20)) })} aria-label="Kitchen time" />
              <span className="text-sm text-muted-foreground">min</span>
            </div>
          </div>
        </SettingsCard>

        <SettingsCard title="Channels">
          {/* P6-06: Swiggy / Zomato through UrbanPiper on the order hub; P6-07: Setup links the outlet there */}
          {MENU_CHANNELS.filter((c) => c !== 'pos').map((c) => (
            <SwitchRow key={c} checked={s.channels[c]} onChange={(v) => set({ channels: { ...s.channels, [c]: v } })} label={CHANNEL_NAME[c]} hint={c === 'ownly' && st?.ownly && s.enabled ? ownlyStatus(st.ownly) : CHANNEL_HINT[c]} icon={<ChannelLogo channel={c} px={36} />}>
              {c === 'swiggy' || c === 'zomato' || c === 'ownly' ? (
                <button
                  type="button"
                  className="btn h-8 px-2 text-xs"
                  disabled={!st?.paired}
                  onClick={() => setSettingUp(c)}
                  title={!st?.paired ? 'Connect to the order hub first (above)' : c === 'ownly' ? 'Link your Ownly restaurant: restaurant ID and the keys from Ownly' : `Link your ${CHANNEL_NAME[c]} outlet: restaurant ID, store details, send the menu`}
                  aria-label={`Setup ${CHANNEL_NAME[c]}`}
                >
                  {(c === 'ownly' ? ownlySetUp(ownlyLink.data) : platformSetUp(platforms.data, c)) ? <CheckCircle2 className="h-3.5 w-3.5 text-ok" /> : <Settings2 className="h-3.5 w-3.5" />} Setup
                </button>
              ) : null}
              <button type="button" className="btn h-8 px-2 text-xs" onClick={() => setSyncing(c)} title="Menu sync: which dishes this channel lists, and its prices" aria-label={`Menu sync for ${CHANNEL_NAME[c]}`}>
                <SlidersHorizontal className="h-3.5 w-3.5" /> Menu sync{syncNote(config.data['online.menuSync'][c])}
              </button>
            </SwitchRow>
          ))}
          {(s.channels.swiggy || s.channels.zomato || s.channels.ownly) && (
            <p className="pb-1 pt-2 text-xs text-muted-foreground">Marketplace orders settle as “Other” when the platform collects payment. Cash your own rider collects is settled at delivery.</p>
          )}
        </SettingsCard>

        <SettingsCard title="Order types">
          <SwitchRow checked={s.fulfilment.pickup} onChange={(v) => set({ fulfilment: { ...s.fulfilment, pickup: v } })} label="Pickup" hint="The customer collects the order at the counter." />
          <SwitchRow checked={s.fulfilment.delivery} onChange={(v) => set({ fulfilment: { ...s.fulfilment, delivery: v } })} label="Delivery" hint="Your own riders deliver. You note the rider when the order goes out." />
        </SettingsCard>

        <SettingsCard title="Payments">
          <SwitchRow checked={s.payments.online} onChange={(v) => set({ payments: { ...s.payments, online: v } })} label="Online payment" hint="UPI, cards and wallets through your payment gateway." />
          <SwitchRow checked={s.payments.cod} onChange={(v) => set({ payments: { ...s.payments, cod: v } })} label="Cash on delivery / at pickup" hint="The customer pays the rider, or at the counter." />
        </SettingsCard>

        <SettingsCard title="Accepting orders">
          <div className="space-y-3 py-2" role="radiogroup" aria-label="Accepting">
            <ModeCard checked={s.acceptMode === 'manual'} onSelect={() => set({ acceptMode: 'manual' })} label="Manual" hint="Staff accept or reject each order on the Online orders screen. Not answered in time: the order is rejected and the customer refunded.">
              <label className="mt-3 flex items-center gap-3 text-sm">
                <span>Time to accept</span>
                <select className="input h-10 w-auto" value={s.acceptTimeoutMin} onChange={(e) => set({ acceptTimeoutMin: Number(e.target.value) })} aria-label="Reject after minutes">
                  {[...new Set([...ACCEPT_MINUTES, s.acceptTimeoutMin])].sort((a, b) => a - b).map((m) => (
                    <option key={m} value={m}>
                      {m} minutes
                    </option>
                  ))}
                </select>
              </label>
            </ModeCard>
            <ModeCard checked={s.acceptMode === 'auto'} onSelect={() => set({ acceptMode: 'auto' })} label="Automatic" hint="Every order is accepted and billed as soon as it arrives, when its prices match the menu." />
          </div>
        </SettingsCard>

        <SettingsCard title="When an order is accepted, print" subtitle="By staff or automatically. Anything not printed here can be printed from the order card (Bill, KOT).">
          <SwitchRow checked={s.printOnAccept.bill} onChange={(v) => set({ printOnAccept: { ...s.printOnAccept, bill: v } })} label="The bill" />
          <SwitchRow checked={s.printOnAccept.kot} onChange={(v) => set({ printOnAccept: { ...s.printOnAccept, kot: v } })} label="Kitchen tickets (KOT)" hint="On the stations’ printers, as set in Settings › Kitchen." />
        </SettingsCard>
        </>
        ) : (
        <>
        <div className="grid grid-cols-2 gap-x-8 gap-y-3">
          <Field label="GST on delivery and packaging charges" hint="Ask your CA. “Not set” blocks delivery and packaging charges.">
            <select className="input" value={s.feeTaxBp ?? ''} onChange={(e) => set({ feeTaxBp: e.target.value === '' ? null : Number(e.target.value) })} aria-label="GST on charges">
              {FEE_GST.map(([v, l]) => (
                <option key={l} value={v ?? ''}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <h3 className="mb-2 mt-8 font-semibold">Pickup and packaging</h3>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Pickup: minimum order (₹)">
            <input className="input" inputMode="decimal" value={rupees(svc.pickup.minOrder)} onChange={(e) => setSvc({ pickup: { ...svc.pickup, minOrder: money(e.target.value) } })} aria-label="Pickup minimum" />
          </Field>
          <Field label="Pickup: ready in (minutes)">
            <input className="input" inputMode="numeric" value={svc.pickup.etaMinutes} onChange={(e) => setSvc({ pickup: { ...svc.pickup, etaMinutes: Math.min(240, Math.max(5, Number(e.target.value) || 20)) } })} aria-label="Pickup ready in" />
          </Field>
          <Field label="Packaging charge per order (₹)">
            <input className="input" inputMode="decimal" value={rupees(svc.packagingFee)} onChange={(e) => setSvc({ packagingFee: Math.min(500_00, money(e.target.value)) })} aria-label="Packaging charge" />
          </Field>
        </div>

        <h3 className="mb-2 mt-8 font-semibold">Delivery</h3>
        <div className="mb-1 flex flex-wrap gap-x-6 gap-y-2" role="radiogroup" aria-label="Serviceability by">
          {DELIVERY_MODES.map(([m, label]) => (
            <label key={m} className="flex cursor-pointer items-center gap-2 text-sm font-medium">
              <input
                type="radio"
                name="delivery-mode"
                className="h-4 w-4 accent-primary"
                checked={svc.mode === m}
                onChange={() => {
                  setDrawing(null);
                  setSelectedArea(null);
                  setSvc({ mode: m });
                }}
              />
              {label}
            </label>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{DELIVERY_MODES.find(([m]) => m === svc.mode)?.[2]}</p>
        <StoreLocationMap
          location={svc.location}
          bandsKm={svc.mode === 'km' ? svc.zones.map((z) => z.upToKm) : []}
          roadFactor={svc.roadFactor}
          onPick={(p, address) => setSvc({ location: { lat: p.lat, lng: p.lng, label: address } })}
          areas={svc.mode === 'areas' ? svc.areas : []}
          selectedArea={svc.mode === 'areas' ? selectedArea : null}
          onMoveCorner={(i, c, p) => setSvc({ areas: svc.areas.map((a, j) => (j === i ? { ...a, points: a.points.map((q, k) => (k === c ? p : q)) } : a)) })}
          drawing={svc.mode === 'areas' ? (drawing?.points ?? null) : null}
          onAddCorner={(p) => setDrawing((d) => (d && d.points.length < 60 ? { ...d, points: [...d.points, p] } : d))}
          markers={pinMarkers}
          fit={pinMarkers.length ? { key: pinMarkers.map((m) => m.label).sort().join(','), points: pinMarkers } : null}
          belowSearch={
            <div className="mb-3">
              <div className="grid grid-cols-3 gap-3">
                <Field label="Store latitude">
                  <input className="input" inputMode="decimal" value={svc.location?.lat ?? ''} onChange={(e) => setSvc({ location: { lat: Number(e.target.value), lng: svc.location?.lng ?? 0, label: svc.location?.label ?? '' } })} placeholder="22.5726" aria-label="Latitude" />
                </Field>
                <Field label="Store longitude">
                  <input className="input" inputMode="decimal" value={svc.location?.lng ?? ''} onChange={(e) => setSvc({ location: { lat: svc.location?.lat ?? 0, lng: Number(e.target.value), label: svc.location?.label ?? '' } })} placeholder="88.3639" aria-label="Longitude" />
                </Field>
                <Field label="Selected address">
                  <input
                    className="input bg-secondary"
                    readOnly
                    value={svc.location?.label ?? ''}
                    placeholder="Search the area above or click the map"
                    title={svc.location?.label || undefined}
                    aria-label="Selected address"
                  />
                </Field>
              </div>
              {svc.mode === 'areas' ? (
                <div className="mt-3">
                  <MapAreasEditor part="controls" areas={svc.areas} onChange={(areas) => setSvc({ areas })} selected={selectedArea} onSelect={setSelectedArea} drawing={drawing} onDrawing={setDrawing} money={money} />
                </div>
              ) : svc.mode === 'pincodes' ? (
                <div className="mt-3">
                  <PincodeAreasEditor part="controls" areas={svc.pincodeAreas} onChange={(pincodeAreas) => setSvc({ pincodeAreas })} money={money} notOnMap={notOnMap} finding={findingPins} />
                  <PincodeAreasEditor part="table" areas={svc.pincodeAreas} onChange={(pincodeAreas) => setSvc({ pincodeAreas })} money={money} />
                </div>
              ) : null}
            </div>
          }
        />
        {svc.mode === 'areas' ? (
          <MapAreasEditor part="table" areas={svc.areas} onChange={(areas) => setSvc({ areas })} selected={selectedArea} onSelect={setSelectedArea} drawing={drawing} onDrawing={setDrawing} money={money} />
        ) : svc.mode === 'pincodes' ? null : (
        <>
        <table className="mt-3 w-full text-sm" aria-label="Delivery bands">
          {/* each heading sits centred over its box (the boxes centre their numbers), with the same gap as the boxes */}
          <thead className="text-center text-muted-foreground [&_th]:pl-0 [&_th]:pr-2">
            <tr>
              <th>Up to (km)</th>
              <th>Delivery charge (₹)</th>
              <th>Minimum order (₹)</th>
              <th>Free delivery above (₹)</th>
              <th>Delivery time (min)</th>
              <th />
            </tr>
          </thead>
          {/* a gap between bands (and under the headings), so the rows of boxes do not touch */}
          <tbody className="[&_td]:pt-2">
            {svc.zones.map((z, i) => {
              const setZone = (patch: Partial<typeof z>) => setSvc({ zones: svc.zones.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
              return (
                <tr key={i}>
                  <td className="pr-2">
                    <input className="input h-9" inputMode="decimal" value={z.upToKm} onChange={(e) => setZone({ upToKm: Number(e.target.value) })} aria-label={`Band ${i + 1} up to km`} />
                  </td>
                  <td className="pr-2">
                    <input className="input h-9" inputMode="decimal" value={rupees(z.deliveryFee)} onChange={(e) => setZone({ deliveryFee: money(e.target.value) })} aria-label={`Band ${i + 1} delivery charge`} />
                  </td>
                  <td className="pr-2">
                    <input className="input h-9" inputMode="decimal" value={rupees(z.minOrder)} onChange={(e) => setZone({ minOrder: money(e.target.value) })} aria-label={`Band ${i + 1} minimum order`} />
                  </td>
                  <td className="pr-2">
                    <input className="input h-9" inputMode="decimal" value={z.freeDeliveryAbove === null ? '' : rupees(z.freeDeliveryAbove)} onChange={(e) => setZone({ freeDeliveryAbove: e.target.value.trim() ? money(e.target.value) : null })} placeholder="Never free" aria-label={`Band ${i + 1} free above`} />
                  </td>
                  <td className="pr-2">
                    <input className="input h-9" inputMode="numeric" value={z.etaMinutes} onChange={(e) => setZone({ etaMinutes: Math.min(240, Math.max(5, Number(e.target.value) || 30)) })} aria-label={`Band ${i + 1} delivery time`} />
                  </td>
                  <td>
                    <button type="button" className="btn h-9 w-9 px-0" onClick={() => setSvc({ zones: svc.zones.filter((_, j) => j !== i) })} aria-label={`Remove band ${i + 1}`}>
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {svc.zones.length < 6 ? (
          <button type="button" className="btn mt-2 h-9" onClick={() => setSvc({ zones: [...svc.zones, { upToKm: (svc.zones.at(-1)?.upToKm ?? 0) + 3, deliveryFee: 4000, minOrder: 20000, freeDeliveryAbove: null, etaMinutes: 50 }] })}>
            <Plus className="h-4 w-4" /> Add a band
          </button>
        ) : null}
        {svc.zones[0] ? <p className="mt-1 text-xs text-muted-foreground">First band: {formatINR(svc.zones[0].deliveryFee)} up to {svc.zones[0].upToKm} km. Distance is the road estimate the hub works out.</p> : null}
        <div className="mt-3 max-w-xs">
          <Field label="Road factor" hint="Road distance ÷ straight-line distance, used when the hub has no road map (1.30 is usual in cities).">
            <input
              className="input"
              inputMode="decimal"
              value={svc.roadFactor}
              onChange={(e) => setSvc({ roadFactor: Math.min(2, Math.max(1, Number(e.target.value) || 1.3)) })}
              aria-label="Road factor"
            />
          </Field>
        </div>
        </>
        )}

        <div className="mb-2 mt-8 flex items-center gap-3">
          <h3 className="font-semibold">Opening hours (online)</h3>
          {/* Monday is key 1 (0 = Sunday) */}
          <button
            type="button"
            className="btn h-8 px-3 text-xs"
            onClick={() => {
              const monday = svc.hours['1' as unknown as keyof Serviceability['hours']];
              setSvc({ hours: Object.fromEntries(DAYS.map((_, d) => [String(d), monday.map((s) => ({ ...s }))])) as Serviceability['hours'] });
            }}
          >
            Copy Monday to all days
          </button>
        </div>
        {s.channels.ownly ? <p className="mb-2 text-sm text-muted-foreground">Ownly uses these hours, the store location and the packaging charge. Manage Ownly delivery coverage in Ownly.</p> : null}
        <table className="text-sm" aria-label="Opening hours">
          <tbody>
            {DAYS.map((name, d) => {
              const key = String(d) as unknown as keyof Serviceability['hours'];
              const slots = svc.hours[key];
              const setSlots = (next: typeof slots) => setSvc({ hours: { ...svc.hours, [key]: next } });
              return (
                <tr key={d}>
                  <td className="w-28 py-1.5 font-semibold">{name}</td>
                  {slots.map((sl, i) => (
                    <td key={i} className="whitespace-nowrap py-1.5 pr-3">
                      <input type="time" className="input h-11 w-36" value={sl.open} onChange={(e) => setSlots(slots.map((x, j) => (j === i ? { ...x, open: e.target.value } : x)))} aria-label={`${name} opens ${i + 1}`} />
                      <span className="px-1">–</span>
                      <input type="time" className="input h-11 w-36" value={sl.close} onChange={(e) => setSlots(slots.map((x, j) => (j === i ? { ...x, close: e.target.value } : x)))} aria-label={`${name} closes ${i + 1}`} />
                    </td>
                  ))}
                  <td className="py-1.5">
                    <div className="flex gap-2">
                    {slots.length < 2 ? (
                      <button type="button" className="btn h-11 px-4 text-sm font-semibold" onClick={() => setSlots([...slots, { open: '19:00', close: '23:00' }])}>
                        + second time
                      </button>
                    ) : null}
                    {slots.length > 0 ? (
                      <button type="button" className="btn h-11 px-4 text-sm font-semibold" onClick={() => setSlots(slots.slice(0, -1))}>
                        {slots.length === 1 ? 'Closed' : 'Remove'}
                      </button>
                    ) : (
                      <button type="button" className="btn h-11 px-4 text-sm font-semibold" onClick={() => setSlots([{ open: '12:00', close: '23:00' }])}>
                        Open this day
                      </button>
                    )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </>
        )}

        <ErrorText error={error} />
        <div className="mt-6 flex items-center gap-3">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            Save
          </button>
          {saved ? <span className="text-sm font-semibold text-ok">Saved: the hub gets the changes within seconds.</span> : null}
        </div>
      </form>
      {settingUp === 'ownly' ? <OwnlySetupDialog onClose={() => setSettingUp(null)} /> : settingUp ? <PlatformSetupDialog platform={settingUp} onClose={() => setSettingUp(null)} /> : null}
      {syncing ? <MenuSyncDialog channel={syncing} hubConnected={st?.connection === 'connected'} onClose={() => setSyncing(null)} /> : null}
    </div>
  );
}

const CHANNEL_NAME = MENU_CHANNEL_NAME;
function ownlyStatus(status: NonNullable<OnlineStatus['ownly']>): string {
  if (!status.enabled) return 'Ownly is paused in PosiNext Cloud.';
  if (status.menuPending) return 'Ownly is processing your menu.';
  if (!status.menuPublished) return 'Waiting for Ownly to confirm your menu.';
  return status.ordering ? 'Ownly is taking orders.' : 'Ownly ordering is closed.';
}
const CHANNEL_HINT: Record<SalesChannel, string> = {
  website: 'Your own ordering website.',
  app: 'Your own ordering app.',
  swiggy: 'Through the order hub. Setup links your Swiggy outlet.',
  zomato: 'Through the order hub. Setup links your Zomato outlet.',
  ownly: 'Through the order hub. Setup links your Ownly restaurant.',
};
/** The hub's reject-after choices (2–15 minutes, as onlineSettingsSchema allows). */
const ACCEPT_MINUTES = [2, 3, 5, 7, 10, 15];

/** A white rounded section, its rows divided by thin lines. */
function SettingsCard({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <section className="mb-4 rounded-2xl border border-border bg-card px-5 pb-2 pt-4" aria-label={title}>
      <h3 className="text-lg font-semibold">{title}</h3>
      {subtitle ? <p className="text-sm text-muted-foreground">{subtitle}</p> : null}
      <div className="divide-y divide-border">{children}</div>
    </section>
  );
}

/** A selectable card with a radio; the chosen one is tinted and shows its extra controls. */
function ModeCard({ checked, onSelect, label, hint, children }: { checked: boolean; onSelect: () => void; label: string; hint: string; children?: ReactNode }) {
  return (
    <div className={`rounded-xl border p-4 transition-colors ${checked ? 'border-primary bg-accent' : 'border-border'}`}>
      <label className="flex cursor-pointer items-start gap-3">
        <input type="radio" name="accept-mode" className="mt-1" checked={checked} onChange={onSelect} />
        <span>
          <span className="block font-semibold">{label}</span>
          <span className="block text-sm text-muted-foreground">{hint}</span>
        </span>
      </label>
      {checked && children ? <div className="pl-8">{children}</div> : null}
    </div>
  );
}

/** " · 12 dishes" / " · +15%" beside a channel's Menu sync button, when it is not "everything at the POS price". */
function syncNote(c: ChannelSync): string {
  const what = c.mode === 'all' ? '' : c.mode === 'include' ? `only ${c.items.length}` : `${c.items.length} left out`;
  const price = c.pricing === 'custom' ? (c.markupBp ? `${c.markupBp > 0 ? '+' : ''}${c.markupBp / 100}%` : 'own prices') : '';
  const note = [what, price].filter(Boolean).join(', ');
  return note ? ` · ${note}` : '';
}
