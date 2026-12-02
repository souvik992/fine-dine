// Settings › KOT design: an uploaded KOT template (.tiffinkot, as quickPOS) or the standard KOT with its choices,
// with a live preview of a sample ticket (docs/print-designs.md).
import { DEFAULT_KOT_DISPLAY, type KotDisplay, type OutletConfig, type PrintDesign } from '@dinepos/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useApp } from '../app-context.js';
import { DesignFileCard, DesignProblems } from './DesignFileCard.js';
import { ErrorText, Field, SectionHeader, Toggle, useSave } from './common.js';

const SHOW: Array<[keyof KotDisplay, string, string?]> = [
  ['showOutletName', 'Restaurant name', 'At the top of the ticket.'],
  ['showOrderType', 'Order type', 'DINE-IN, TAKEAWAY, DELIVERY or ONLINE.'],
  ['showTable', 'Table and area'],
  ['showCovers', 'Covers'],
  ['showCaptain', 'Captain'],
  ['showTime', 'Time and date'],
  ['showCourses', 'Course headings', 'When a ticket has more than one course.'],
  ['showAddons', 'Add-ons and choices', 'Spice level, extra cheese… under each dish.'],
  ['showNotes', 'Notes', 'The note on each dish and the order’s note.'],
  ['showItemCount', 'Item and quantity count', 'At the bottom of the ticket.'],
];

const SIZES: Array<[KotDisplay['itemSize'], string]> = [
  ['normal', 'Normal'],
  ['tall', 'Tall'],
  ['big', 'Big'],
];

interface Draft {
  display: KotDisplay;
  design: PrintDesign | null;
}

const toDraft = (c: OutletConfig): Draft => ({ display: c['kot.display'], design: c['kot.design'] });
const draftConfig = (d: Draft): Pick<OutletConfig, 'kot.display' | 'kot.design'> => ({ 'kot.display': { ...d.display, headerLine: d.display.headerLine.trim() }, 'kot.design': d.design });

export function KotDesignSettings() {
  const { api } = useApp();
  const config = useQuery({ queryKey: ['config'], queryFn: () => api.get<OutletConfig>('/v1/config') });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState(false);
  const { save, busy, error } = useSave();
  useEffect(() => {
    if (config.data && !draft) setDraft(toDraft(config.data));
  }, [config.data, draft]);
  if (!draft || !config.data) return <p className="text-muted-foreground">Loading…</p>;

  const set = (patch: Partial<Draft>) => {
    setDraft({ ...draft, ...patch });
    setSaved(false);
  };
  const show = (patch: Partial<KotDisplay>) => set({ display: { ...draft.display, ...patch } });
  const next = draftConfig(draft);
  const changed = Object.fromEntries(Object.entries(next).filter(([k, v]) => JSON.stringify(config.data[k as keyof OutletConfig]) !== JSON.stringify(v)));
  const dirty = Object.keys(changed).length > 0;
  const templated = draft.design !== null;

  return (
    <div className="grid max-w-6xl gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!dirty) return setSaved(true);
          void save('SetConfig', { values: changed }).then((ok) => setSaved(ok));
        }}
      >
        <SectionHeader title="KOT design" subtitle="How kitchen order tickets look at every station. The KOT number, station and dishes always print." />

        <DesignFileCard kind="kot" design={draft.design} onChange={(design) => set({ design })} />

        <fieldset className={`mt-4 space-y-4 rounded-xl border border-border bg-card p-5 ${templated ? 'opacity-50' : ''}`} disabled={templated}>
          <legend className="px-1 text-sm font-bold">Dishes and header</legend>
          <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Dish size">
            <span className="mr-2 text-sm font-semibold">Dish size</span>
            {SIZES.map(([s, label]) => (
              <button key={s} type="button" role="radio" aria-checked={draft.display.itemSize === s} className="tab" aria-selected={draft.display.itemSize === s} onClick={() => show({ itemSize: s })}>
                {label}
              </button>
            ))}
          </div>
          <Field label="Line at the top" hint="Optional, up to 32 characters, e.g. “Kitchen copy”.">
            <input className="input" maxLength={32} value={draft.display.headerLine} onChange={(e) => show({ headerLine: e.target.value })} />
          </Field>
        </fieldset>

        <fieldset className={`mt-4 rounded-xl border border-border bg-card p-5 ${templated ? 'opacity-50' : ''}`} disabled={templated}>
          <legend className="px-1 text-sm font-bold">Show on the KOT</legend>
          <div className="grid grid-cols-2 gap-x-6 gap-y-3">
            {SHOW.map(([key, label, hint]) => (
              <Toggle key={key} checked={draft.display[key] as boolean} onChange={(on) => show({ [key]: on })} label={label} hint={hint} />
            ))}
          </div>
          <button type="button" className="mt-4 text-sm font-semibold text-primary hover:underline" onClick={() => set({ display: DEFAULT_KOT_DISPLAY })}>
            Back to the standard choices
          </button>
        </fieldset>

        <ErrorText error={error} />
        <div className="mt-5 flex items-center gap-3">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
          {saved && !dirty ? (
            <span className="text-sm font-semibold text-ok" role="status">
              Saved. New KOTs print like this.
            </span>
          ) : dirty ? (
            <span className="text-sm text-muted-foreground">Not saved yet: the preview shows your changes.</span>
          ) : null}
        </div>
      </form>

      <div className="xl:sticky xl:top-0 xl:self-start">
        <KotPreview config={next} />
      </div>
    </div>
  );
}

function KotPreview({ config }: { config: ReturnType<typeof draftConfig> }) {
  const { api } = useApp();
  const [widthMm, setWidthMm] = useState<58 | 80>(80);
  // Debounced so typing in the header line does not render on every key.
  const body = JSON.stringify({ widthMm, config });
  const [sent, setSent] = useState(body);
  useEffect(() => {
    const t = setTimeout(() => setSent(body), 250);
    return () => clearTimeout(t);
  }, [body]);
  const preview = useQuery({
    queryKey: ['kot-preview', sent],
    queryFn: () => api.send<{ preview: string }>('POST', '/v1/kot-preview', JSON.parse(sent)),
    placeholderData: keepPreviousData,
    retry: false,
  });
  const cols = widthMm === 80 ? 48 : 32;

  return (
    <section className="rounded-xl border border-border bg-card p-4" aria-label="KOT preview">
      <div className="mb-2 flex items-center gap-2">
        <h3 className="font-semibold">Preview</h3>
        <span className="text-xs text-muted-foreground">sample ticket</span>
        <div className="ml-auto flex gap-1" role="radiogroup" aria-label="Paper width">
          {([80, 58] as const).map((w) => (
            <button key={w} type="button" role="radio" aria-checked={widthMm === w} className="tab h-8" aria-selected={widthMm === w} onClick={() => setWidthMm(w)}>
              {w} mm
            </button>
          ))}
        </div>
      </div>
      {preview.isError ? (
        <div className="mb-2">
          <DesignProblems error={preview.error} />
        </div>
      ) : null}
      <div className="max-h-[70vh] overflow-auto rounded-lg border border-border bg-white px-3 py-4 text-black">
        {preview.data ? (
          <pre data-testid="kot-preview" className="mx-auto font-mono text-[11px] leading-[1.35]" style={{ width: `${cols}ch` }}>
            {preview.data.preview.split('\n').map((l, i) => (
              <div key={i}>{l || ' '}</div>
            ))}
          </pre>
        ) : (
          <p className="text-sm text-gray-500">{preview.isError ? 'The preview could not be made.' : 'Loading…'}</p>
        )}
      </div>
    </section>
  );
}
