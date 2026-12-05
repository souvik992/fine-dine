import { parsePincodes, type MapArea, type PincodeArea } from '@dinepos/shared';
import { PenLine, Plus, Trash2, Undo2 } from 'lucide-react';
import { useState } from 'react';
import type { LatLng } from '../online/map-view.js';
import { AREA_COLOURS } from './StoreLocationMap.js';

const rupees = (paise: number) => String(paise / 100);
export const MAX_AREAS = 20;
export const MAX_AREA_CORNERS = 60;
/** Charges a new area starts with (changed in its row). */
export const NEW_AREA_CHARGES = { deliveryFee: 3000, minOrder: 10000, freeDeliveryAbove: null, etaMinutes: 35 } as const;

type Charges = Pick<MapArea, 'deliveryFee' | 'minOrder' | 'freeDeliveryAbove' | 'etaMinutes'>;

/** The four charge boxes of an area row (same as a distance band's). */
function ChargeCells({ a, label, money, onChange }: { a: Charges; label: string; money: (v: string) => number; onChange: (patch: Partial<Charges>) => void }) {
  return (
    <>
      <td className="pr-2">
        <input className="input h-9 w-full min-w-0" inputMode="decimal" value={rupees(a.deliveryFee)} onChange={(e) => onChange({ deliveryFee: money(e.target.value) })} aria-label={`${label} delivery charge`} />
      </td>
      <td className="pr-2">
        <input className="input h-9 w-full min-w-0" inputMode="decimal" value={rupees(a.minOrder)} onChange={(e) => onChange({ minOrder: money(e.target.value) })} aria-label={`${label} minimum order`} />
      </td>
      <td className="pr-2">
        <input
          className="input h-9 w-full min-w-0"
          inputMode="decimal"
          value={a.freeDeliveryAbove === null ? '' : rupees(a.freeDeliveryAbove)}
          onChange={(e) => onChange({ freeDeliveryAbove: e.target.value.trim() ? money(e.target.value) : null })}
          placeholder="Never free"
          aria-label={`${label} free above`}
        />
      </td>
      <td className="pr-2">
        <input className="input h-9 w-full min-w-0" inputMode="numeric" value={a.etaMinutes} onChange={(e) => onChange({ etaMinutes: Math.min(240, Math.max(5, Number(e.target.value) || 30)) })} aria-label={`${label} delivery time`} />
      </td>
    </>
  );
}

// short headings and fixed column widths, so a row fits the settings page (the full meaning is on each box's label)
const CHARGE_HEADINGS = (
  <>
    <th title="Delivery charge (₹)">Delivery (₹)</th>
    <th title="Minimum order (₹)">Min order (₹)</th>
    <th title="Free delivery above (₹)">Free above (₹)</th>
    <th title="Delivery time (minutes)">Time (min)</th>
  </>
);
/** Column widths for the four charge boxes (fixed table layout). */
const CHARGE_COLS = (
  <>
    <col className="w-[6.5rem]" />
    <col className="w-[6.5rem]" />
    <col className="w-[6.5rem]" />
    <col className="w-[5.5rem]" />
  </>
);

/** A new area being drawn on the map: its corners so far, and the area it replaces (Redraw) or null (a new one). */
export interface DrawingArea {
  points: LatLng[];
  replace: number | null;
}

/**
 * Delivery by map area: the areas drawn on the map, each with its own charges. Draw one by clicking its corners on
 * the map; select a row to drag its corners; the first area holding the delivery point applies. `part`: 'controls'
 * (Draw a new area and the drawing bar, shown above the map) or 'table' (the areas and their charges, below it).
 */
export function MapAreasEditor({
  part,
  areas,
  onChange,
  selected,
  onSelect,
  drawing,
  onDrawing,
  money,
}: {
  part: 'controls' | 'table';
  areas: MapArea[];
  onChange: (areas: MapArea[]) => void;
  selected: number | null;
  onSelect: (i: number | null) => void;
  drawing: DrawingArea | null;
  onDrawing: (d: DrawingArea | null) => void;
  money: (v: string) => number;
}) {
  const setArea = (i: number, patch: Partial<MapArea>) => onChange(areas.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  const finish = () => {
    if (!drawing || drawing.points.length < 3) return;
    if (drawing.replace !== null) {
      setArea(drawing.replace, { points: drawing.points });
      onSelect(drawing.replace);
    } else {
      onChange([...areas, { name: `Area ${areas.length + 1}`, points: drawing.points, ...NEW_AREA_CHARGES }]);
      onSelect(areas.length);
    }
    onDrawing(null);
  };
  if (part === 'controls') {
    if (drawing) {
      return (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2 text-sm" role="status">
          <b>{drawing.replace !== null ? `Redrawing ${areas[drawing.replace]?.name ?? 'the area'}` : 'Drawing a new area'}:</b>
          <span className="text-muted-foreground">
            {drawing.points.length} corner{drawing.points.length === 1 ? '' : 's'} so far. Click the map at each corner, in order around the area.
          </span>
          <span className="ml-auto flex gap-2">
            <button type="button" className="btn h-8" disabled={!drawing.points.length} onClick={() => onDrawing({ ...drawing, points: drawing.points.slice(0, -1) })}>
              <Undo2 className="h-4 w-4" /> Undo corner
            </button>
            <button type="button" className="btn h-8" onClick={() => onDrawing(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary h-8" disabled={drawing.points.length < 3} onClick={finish} title={drawing.points.length < 3 ? 'An area needs at least 3 corners' : undefined}>
              Finish area
            </button>
          </span>
        </div>
      );
    }
    return (
      <div className="mb-3 flex flex-wrap items-center gap-3">
        {areas.length < MAX_AREAS ? (
          <button
            type="button"
            className="btn h-9"
            onClick={() => {
              onSelect(null);
              onDrawing({ points: [], replace: null });
            }}
          >
            <Plus className="h-4 w-4" /> Draw a new area
          </button>
        ) : null}
        <span className="text-sm text-muted-foreground">
          {areas.length ? 'Select an area’s colour below to drag its corners on the map.' : 'No delivery areas yet. Draw one on the map: the store delivers only inside its areas.'}
        </span>
      </div>
    );
  }
  if (!areas.length) return null;
  return (
    <div className="mt-3">
      <table className="w-full table-fixed text-sm" aria-label="Delivery areas">
        <colgroup>
          <col className="w-6" />
          <col />
          {CHARGE_COLS}
          <col className="w-[5.5rem]" />
        </colgroup>
        <thead className="text-center text-xs text-muted-foreground [&_th]:pl-0 [&_th]:pr-2">
          <tr>
            <th />
            <th>Area name</th>
            {CHARGE_HEADINGS}
            <th />
          </tr>
        </thead>
        <tbody className="[&_td]:pt-2">
          {areas.map((a, i) => {
            const label = `Area ${i + 1}`;
            const on = selected === i && !drawing;
            return (
              <tr key={i} className={on ? 'bg-primary/5' : undefined} onFocusCapture={() => !drawing && onSelect(i)}>
                <td className="pr-2">
                  <button
                    type="button"
                    className="block h-4 w-4 rounded-sm border border-black/20"
                    style={{ background: AREA_COLOURS[i % AREA_COLOURS.length] }}
                    onClick={() => onSelect(on ? null : i)}
                    aria-label={`Show the corners of ${a.name || label}`}
                    title="Select to drag its corners on the map"
                  />
                </td>
                <td className="pr-2">
                  <input className="input h-9 w-full min-w-0" maxLength={60} value={a.name} onChange={(e) => setArea(i, { name: e.target.value })} aria-label={`${label} name`} />
                </td>
                <ChargeCells a={a} label={label} money={money} onChange={(patch) => setArea(i, patch)} />
                <td className="whitespace-nowrap">
                  <button
                    type="button"
                    className="btn mr-1 h-9 w-9 px-0"
                    disabled={!!drawing}
                    onClick={() => {
                      onSelect(null);
                      onDrawing({ points: [], replace: i });
                    }}
                    aria-label={`Redraw ${label}`}
                    title="Redraw this area on the map"
                  >
                    <PenLine className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    className="btn h-9 w-9 px-0"
                    disabled={!!drawing}
                    onClick={() => {
                      onSelect(null);
                      onChange(areas.filter((_, j) => j !== i));
                    }}
                    aria-label={`Remove ${label}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {areas.length > 1 ? <p className="mt-1 text-xs text-muted-foreground">Where areas overlap, the one higher in this list applies.</p> : null}
    </div>
  );
}

/** One PIN code list: the PIN codes are typed freely and kept as the valid ones; anything else is pointed out. */
function PincodeRow({ a, i, money, onChange, onRemove }: { a: PincodeArea; i: number; money: (v: string) => number; onChange: (patch: Partial<PincodeArea>) => void; onRemove: () => void }) {
  const [text, setText] = useState(a.pincodes.join(', '));
  const { invalid } = parsePincodes(text);
  const label = `PIN code area ${i + 1}`;
  return (
    <>
      <tr>
        <td className="pr-2 pt-4 align-top">
          <span className="block h-4 w-4 rounded-full border border-black/20" style={{ background: AREA_COLOURS[i % AREA_COLOURS.length] }} aria-hidden />
        </td>
        <td className="pr-2 align-top">
          <input className="input h-9 w-full min-w-0" maxLength={60} value={a.name} onChange={(e) => onChange({ name: e.target.value })} aria-label={`${label} name`} />
        </td>
        <td className="pr-2 align-top">
          <textarea
            className="input min-h-9 w-full min-w-0 resize-none py-1.5 [field-sizing:content]"
            rows={1}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              onChange({ pincodes: parsePincodes(e.target.value).pincodes });
            }}
            onBlur={() => setText(parsePincodes(text).pincodes.join(', ') + (invalid.length ? `, ${invalid.join(', ')}` : ''))}
            placeholder="560043, 560016"
            aria-label={`${label} PIN codes`}
          />
        </td>
        <ChargeCells a={a} label={label} money={money} onChange={onChange} />
        <td className="align-top">
          <button type="button" className="btn h-9 w-9 px-0" onClick={onRemove} aria-label={`Remove ${label}`}>
            <Trash2 className="h-4 w-4" />
          </button>
        </td>
      </tr>
      {invalid.length || !a.pincodes.length ? (
        <tr>
          <td colSpan={2} />
          <td colSpan={6} className="pt-1 text-xs text-danger">
            {invalid.length ? `Not a PIN code (6 digits): ${invalid.join(', ')}` : 'Add at least one PIN code.'}
          </td>
        </tr>
      ) : null}
    </>
  );
}

/**
 * Delivery by PIN code: lists of PIN codes, each with its own charges; the first list holding the address's PIN code
 * applies. `part`: 'controls' (Add PIN codes, and what the map could not find; above the map) or 'table' (below it).
 */
export function PincodeAreasEditor({
  part,
  areas,
  onChange,
  money,
  notOnMap = [],
  finding = false,
}: {
  part: 'controls' | 'table';
  areas: PincodeArea[];
  onChange: (areas: PincodeArea[]) => void;
  money: (v: string) => number;
  /** PIN codes the map could not place (they still work for orders). */
  notOnMap?: string[];
  /** Still looking PIN codes up for the map. */
  finding?: boolean;
}) {
  if (part === 'controls') {
    return (
      <div className="mb-3 flex flex-wrap items-center gap-3">
        {areas.length < MAX_AREAS ? (
          <button type="button" className="btn h-9" onClick={() => onChange([...areas, { name: `Area ${areas.length + 1}`, pincodes: [], ...NEW_AREA_CHARGES }])}>
            <Plus className="h-4 w-4" /> Add PIN codes
          </button>
        ) : null}
        <span className="text-sm text-muted-foreground">
          {!areas.length
            ? 'No PIN codes yet. Add a list: the store delivers only to the PIN codes listed.'
            : finding
              ? 'Putting the PIN codes on the map…'
              : 'Each PIN code shows on the map at its centre, in its list’s colour.'}
        </span>
        {notOnMap.length ? <span className="w-full text-xs text-muted-foreground">Not found on the map (still used for orders): {notOnMap.join(', ')}</span> : null}
      </div>
    );
  }
  if (!areas.length) return null;
  return (
    <div>
      <table className="w-full table-fixed text-sm" aria-label="PIN code areas">
        <colgroup>
          <col className="w-6" />
          <col className="w-28" />
          <col />
          {CHARGE_COLS}
          <col className="w-11" />
        </colgroup>
        <thead className="text-center text-xs text-muted-foreground [&_th]:pl-0 [&_th]:pr-2">
          <tr>
            <th />
            <th>Area name</th>
            <th title="Type PIN codes with commas or spaces between">PIN codes</th>
            {CHARGE_HEADINGS}
            <th />
          </tr>
        </thead>
        <tbody className="[&_td]:pt-2">
          {areas.map((a, i) => (
            <PincodeRow
              // a row added or removed starts the rows again from what is saved, so typed text never moves to another row
              key={`${areas.length}-${i}`}
              a={a}
              i={i}
              money={money}
              onChange={(patch) => onChange(areas.map((x, j) => (j === i ? { ...x, ...patch } : x)))}
              onRemove={() => onChange(areas.filter((_, j) => j !== i))}
            />
          ))}
        </tbody>
      </table>
      {areas.length > 1 ? <p className="mt-1 text-xs text-muted-foreground">A PIN code in two lists uses the one higher in this list.</p> : null}
    </div>
  );
}
