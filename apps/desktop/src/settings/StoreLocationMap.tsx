import { Maximize, Minimize, Minus, Plus, Search } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { parsePlaces, pastedPoint, placeReverseUrl, placeSearchUrl, pointAt, project, pxPerKm, unproject, viewAt, type LatLng, type Place } from '../online/map-view.js';
import { ApiError } from '../api/client.js';
import { useApp } from '../app-context.js';
import { MapTileImg } from '../online/MapTileImg.js';

const H = 360;
const INDIA: LatLng = { lat: 22.35, lng: 78.67 };
const MIN_ZOOM = 4;
const MAX_ZOOM = 18;
/** Zoom levels per px of wheel scroll: one mouse-wheel notch (about 100 px) is about two-thirds of a level, like online maps. */
const WHEEL_ZOOM_PER_PX = 1 / 150;
/** The most one wheel event may scroll (px): a fast flick or a high-resolution wheel cannot leap levels. */
const WHEEL_MAX_PX = 100;
/** Each animation frame closes this share of the gap to the target zoom (ease-out, about 1/4 s to settle). */
const EASE = 0.2;
/** Zoom levels per click of + or −. */
const BUTTON_STEP = 1;
/** Colours for delivery areas on the map (one per area, in turn). */
export const AREA_COLOURS = ['#1f6feb', '#d1242f', '#1a7f37', '#9a6700', '#8250df', '#bf3989', '#0a7ea4', '#cf4f0a'];
/** How close (px) a press must be to an area's corner to drag it. */
const CORNER_HIT = 10;

/** A labelled dot on the map (a PIN code's centre). */
export interface MapMarker extends LatLng {
  label: string;
  colour: string;
}

/** A delivery area to show on the map. */
export interface MapAreaShape {
  name: string;
  points: LatLng[];
}

/**
 * Settings › Online orders › Delivery: the store on a map with a ring for each delivery band. Click to put the store
 * there; drag to move around; + / − or the mouse wheel to zoom (smoothly, toward the mouse). Rings are the straight-line reach of each band
 * (its km ÷ the road factor), since bands count road distance. Type an area name to search as you type and jump there.
 * `onPick` gets the point and its address: the chosen place's name, or for a click on the map the address found for
 * that point (first '' while it is looked up, then the address; '' when none is found).
 */
export function StoreLocationMap({
  location,
  bandsKm,
  roadFactor,
  onPick,
  areas = [],
  selectedArea = null,
  onMoveCorner,
  drawing = null,
  onAddCorner,
  belowSearch,
  markers = [],
  fit = null,
}: {
  location: LatLng | null;
  bandsKm: number[];
  roadFactor: number;
  onPick: (p: LatLng, address: string) => void;
  /** Delivery areas drawn on the map (Delivery by map area). */
  areas?: MapAreaShape[];
  /** This area's corners can be dragged. */
  selectedArea?: number | null;
  onMoveCorner?: (area: number, corner: number, p: LatLng) => void;
  /** A new area being drawn: a click adds a corner (instead of moving the store). */
  drawing?: LatLng[] | null;
  onAddCorner?: (p: LatLng) => void;
  /** Shown between the search box (and its results) and the map: the store's coordinates, area controls. */
  belowSearch?: ReactNode;
  /** Labelled dots (Delivery by PIN code: each PIN code's centre). */
  markers?: MapMarker[];
  /** Bring these points into view whenever `key` changes (new PIN codes found). */
  fit?: { key: string; points: LatLng[] } | null;
}) {
  const { api } = useApp();
  const box = useRef<HTMLDivElement>(null);
  // the latest onPick: an address found after a click must not undo edits made while it was looked up
  const pickRef = useRef(onPick);
  pickRef.current = onPick;
  const lookup = useRef<AbortController | null>(null);
  const pickPoint = (p: LatLng) => {
    lookup.current?.abort();
    const ctl = new AbortController();
    lookup.current = ctl;
    pickRef.current(p, '');
    void (async () => {
      try {
        const res = await fetch(placeReverseUrl(p), { headers: { accept: 'application/json' }, signal: ctl.signal });
        if (!res.ok) return;
        const name = parsePlaces(await res.json())[0]?.name;
        if (name && !ctl.signal.aborted) pickRef.current(p, name.slice(0, 200));
      } catch {
        // offline or no answer: the point is set, the address stays empty (search the area name to fill it)
      }
    })();
  };
  const [width, setWidth] = useState(800);
  const [height, setHeight] = useState(H);
  /** The map over the whole window (bigger, for finding the exact door). */
  const [full, setFull] = useState(false);
  const [zoom, setZoom] = useState(location ? 13 : 5);
  const [centre, setCentre] = useState<LatLng>(location ?? INDIA);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number; c: { x: number; y: number }; moved: boolean; pin: boolean; corner: number | null } | null>(null);
  /** Where the pin is while it is being dragged (map pixels). */
  const [dragPin, setDragPin] = useState<{ x: number; y: number } | null>(null);
  const point = pastedPoint(query);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setWidth(Math.max(200, Math.round(el.clientWidth)));
      setHeight(Math.max(200, Math.round(el.clientHeight)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [full]); // full screen draws the map in a new box

  // Esc leaves full screen (and only that: the settings screen behind stays open)
  useEffect(() => {
    if (!full) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      setFull(false);
    };
    window.addEventListener('keydown', esc, true);
    return () => window.removeEventListener('keydown', esc, true);
  }, [full]);

  // new points to show (PIN codes found): the closest zoom that holds them all, centred between them
  useEffect(() => {
    if (!fit?.points.length) return;
    const margin = 48;
    let z = 16;
    for (; z > MIN_ZOOM; z--) {
      const px = fit.points.map((p) => project(p, z));
      const w = Math.max(...px.map((q) => q.x)) - Math.min(...px.map((q) => q.x));
      const h = Math.max(...px.map((q) => q.y)) - Math.min(...px.map((q) => q.y));
      if (w <= width - 2 * margin && h <= height - 2 * margin) break;
    }
    const px = fit.points.map((p) => project(p, z));
    stopZoom();
    setZoom(z);
    setCentre(unproject((Math.max(...px.map((q) => q.x)) + Math.min(...px.map((q) => q.x))) / 2, (Math.max(...px.map((q) => q.y)) + Math.min(...px.map((q) => q.y))) / 2, z));
  }, [fit?.key]);

  // typed coordinates: bring the store into view when it is off the map
  useEffect(() => {
    if (!location || !Number.isFinite(location.lat) || !Number.isFinite(location.lng)) return;
    const p = viewAt(centre, zoom, width, height, [location]).pins[0]!;
    if (p.x < 0 || p.y < 0 || p.x > width || p.y > height) setCentre(location);
  }, [location?.lat, location?.lng]);

  const valid = location && Number.isFinite(location.lat) && Number.isFinite(location.lng) && location.lat !== 0 ? location : null;
  const view = viewAt(centre, zoom, width, height, valid ? [valid] : []);
  const pin = dragPin ?? view.pins[0];
  const ppk = pxPerKm(valid?.lat ?? centre.lat, zoom);
  /** A map point's pixel in the box now. */
  const toPx = (p: LatLng) => {
    const c = project(centre, zoom);
    const q = project(p, zoom);
    return { x: q.x - c.x + width / 2, y: q.y - c.y + height / 2 };
  };
  const shapes = areas.map((a) => a.points.map(toPx));
  const drawn = drawing?.map(toPx) ?? null;
  // Smooth zoom (like online maps): the zoom eases toward a target, and the place under the mouse stays under it.
  const cam = useRef({ centre, zoom, width, height });
  cam.current = { centre, zoom, width, height };
  const anim = useRef<{ target: number; ax: number; ay: number; raf: number } | null>(null);
  const stopZoom = () => {
    if (anim.current) cancelAnimationFrame(anim.current.raf);
    anim.current = null;
  };
  useEffect(() => stopZoom, []);
  const step = () => {
    const a = anim.current;
    if (!a) return;
    const { centre: c, zoom: z, width: w, height: h } = cam.current;
    const gap = a.target - z;
    const next = Math.abs(gap) < 0.003 ? a.target : z + gap * EASE;
    const at = project(pointAt(c, z, w, h, a.ax, a.ay), next); // the anchor point, kept at the same pixel
    const nc = unproject(at.x - a.ax + w / 2, at.y - a.ay + h / 2, next);
    cam.current = { centre: nc, zoom: next, width: w, height: h };
    setCentre(nc);
    setZoom(next);
    if (next === a.target) anim.current = null;
    else a.raf = requestAnimationFrame(step);
  };
  /** Ease to `target` keeping the map pixel (ax, ay) still. */
  const zoomTo = (target: number, ax: number, ay: number) => {
    const t = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, target));
    if (anim.current) Object.assign(anim.current, { target: t, ax, ay });
    else {
      anim.current = { target: t, ax, ay, raf: 0 };
      anim.current.raf = requestAnimationFrame(step);
    }
  };
  /** Straight to a zoom (a chosen place), no easing. */
  const jumpZoom = (z: number) => {
    stopZoom();
    setZoom(z);
  };
  const targetZoom = () => anim.current?.target ?? zoom;
  const zoomBy = (d: number) => zoomTo(targetZoom() + d * BUTTON_STEP, width / 2, height / 2);

  // the wheel zooms the map, not the settings page behind it (React's onWheel cannot stop the page scrolling)
  const onWheel = useRef<(e: globalThis.WheelEvent) => void>(() => undefined);
  onWheel.current = (e) => {
    e.preventDefault();
    const raw = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * height : e.deltaY; // lines / pages → px
    const px = Math.max(-WHEEL_MAX_PX, Math.min(WHEEL_MAX_PX, raw));
    const r = box.current!.getBoundingClientRect();
    zoomTo(targetZoom() - px * WHEEL_ZOOM_PER_PX, e.clientX - r.left, e.clientY - r.top);
  };
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const h = (e: globalThis.WheelEvent) => onWheel.current(e);
    el.addEventListener('wheel', h, { passive: false });
    return () => el.removeEventListener('wheel', h);
  }, [full]);

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    stopZoom(); // a drag starts from where the zoom is now
    e.currentTarget.setPointerCapture(e.pointerId);
    // on the pin (its head is above the point): drag the pin to the exact door; elsewhere: move the map
    const r = e.currentTarget.getBoundingClientRect();
    const at = { x: e.clientX - r.left, y: e.clientY - r.top };
    // a corner of the selected area (drag it to reshape the area) comes before the pin and the map
    const corners = selectedArea !== null && !drawing ? (shapes[selectedArea] ?? []) : [];
    const corner = corners.findIndex((q) => Math.hypot(q.x - at.x, q.y - at.y) <= CORNER_HIT);
    const onPin = corner < 0 && !drawing && !!pin && Math.abs(at.x - pin.x) <= 16 && at.y <= pin.y + 4 && at.y >= pin.y - 38;
    drag.current = { x: e.clientX, y: e.clientY, c: project(centre, zoom), moved: false, pin: onPin, corner: corner >= 0 ? corner : null };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) d.moved = true;
    if (!d.moved) return;
    const r = e.currentTarget.getBoundingClientRect();
    if (d.corner !== null && selectedArea !== null) onMoveCorner?.(selectedArea, d.corner, pointAt(centre, zoom, width, height, e.clientX - r.left, e.clientY - r.top));
    else if (d.pin) setDragPin({ x: e.clientX - r.left, y: e.clientY - r.top });
    else setCentre(unproject(d.c.x - dx, d.c.y - dy, zoom));
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    setDragPin(null);
    if (!d || d.corner !== null || (d.moved && !d.pin)) return;
    const r = e.currentTarget.getBoundingClientRect();
    const at = pointAt(centre, zoom, width, height, e.clientX - r.left, e.clientY - r.top);
    if (drawing && !d.pin) onAddCorner?.(at); // drawing an area: the click is its next corner
    else pickPoint(at); // a click, or where the pin was dropped
  };
  // search as you type: 400 ms after the last key, the newest search wins
  const skip = useRef(false);
  useEffect(() => {
    if (skip.current) {
      skip.current = false;
      return;
    }
    const q = query.trim();
    setSearchError(null);
    if (q.length < 3 || pastedPoint(q)) {
      setPlaces(null);
      setSearching(false);
      return;
    }
    const ctl = new AbortController();
    setSearching(true);
    const t = setTimeout(() => {
      void (async () => {
        try {
          const res = await fetch(placeSearchUrl(q), { headers: { accept: 'application/json' }, signal: ctl.signal });
          if (!res.ok) throw new Error(String(res.status));
          const found = parsePlaces(await res.json());
          setPlaces(found);
          if (!found.length) setSearchError('No place found with that name yet. Keep typing, or add the city, like "Marathahalli, Bengaluru".');
        } catch {
          if (ctl.signal.aborted) return;
          setPlaces(null);
          setSearchError('Could not search (no internet?). Drag and zoom the map, or type the latitude and longitude.');
        } finally {
          if (!ctl.signal.aborted) setSearching(false);
        }
      })();
    }, 400);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [query]);
  const usePoint = (p: LatLng) => {
    setCentre(p);
    jumpZoom(17);
    setPlaces(null);
    pickPoint(p); // its address is looked up
  };
  // Enter when typing found nothing: the wider search (the outlet server asks Nominatim, near the store)
  const wider = async () => {
    const q = query.trim();
    if (q.length < 3) return;
    setSearching(true);
    setSearchError(null);
    try {
      const near = valid ? `&near=${valid.lat},${valid.lng}` : '';
      const r = await api.get<{ places: Place[] }>(`/v1/maps/places?q=${encodeURIComponent(q)}${near}`);
      setPlaces(r.places);
      if (!r.places.length) setSearchError('No match. Try the area or road name, or paste the coordinates from a map (right-click your shop in any online map and copy the numbers).');
    } catch (e) {
      setSearchError(e instanceof ApiError ? e.message : 'Could not search.');
    } finally {
      setSearching(false);
    }
  };
  const choose = (p: Place) => {
    skip.current = true; // showing the chosen name in the box is not a new search
    setQuery(p.name);
    setCentre(p);
    jumpZoom(16);
    setPlaces(null);
    lookup.current?.abort(); // a click's address still on its way is not wanted any more
    onPick({ lat: p.lat, lng: p.lng }, p.name.slice(0, 200));
  };


  const map = (
    <div className={full ? 'fixed inset-0 z-[100] flex flex-col bg-background p-4' : 'mt-3'} role={full ? 'dialog' : undefined} aria-label={full ? 'Store location map, full screen' : undefined}>
      <div className="relative mb-2">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <input
          className="input w-full pl-9"
          maxLength={120}
          placeholder="Shop name, area or road (like Marathahalli, Bengaluru), or paste map coordinates"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault(); // Enter takes the pasted point, else the first match, else searches wider
              if (point) usePoint(point);
              else if (places?.[0]) choose(places[0]);
              else void wider();
            } else if (e.key === 'Escape' && places?.length) {
              e.stopPropagation();
              setPlaces(null);
            }
          }}
          aria-label="Search area name"
          autoComplete="off"
        />
        {searching ? <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">Searching…</span> : null}
      </div>
      {point ? (
        <button type="button" className="mb-2 w-full rounded-lg border border-border bg-card px-3 py-2 text-left text-sm hover:bg-secondary" onClick={() => usePoint(point)}>
          <b>Use this point</b> <span className="text-muted-foreground">{point.lat}, {point.lng}</span>
        </button>
      ) : null}
      {searchError ? <p className="mb-2 text-sm text-danger">{searchError}</p> : null}
      {places?.length ? (
        <ul className="mb-2 overflow-hidden rounded-lg border border-border bg-card text-sm" aria-label="Places found">
          {places.map((p, i) => (
            <li key={i} className={i ? 'border-t border-border' : ''}>
              <button type="button" className="w-full px-3 py-2 text-left hover:bg-secondary" onClick={() => choose(p)}>
                {p.name}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {belowSearch}
      <div
        ref={box}
        className={`relative w-full cursor-crosshair touch-none select-none overflow-hidden rounded-lg border border-border bg-secondary ${full ? 'min-h-0 flex-1' : ''}`}
        style={full ? undefined : { height: H }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        data-testid="store-map"
        aria-label={drawing ? 'Delivery area map: click to add the next corner of the area' : 'Store location map: click to set the store location'}
      >
        {view.tiles.map((t) => (
          <MapTileImg key={t.key} path={t.src} className="pointer-events-none absolute" style={{ left: t.left, top: t.top, width: t.size, height: t.size }} onError={() => setFailed(true)} />
        ))}
        {markers.length ? (
          <svg className="pointer-events-none absolute inset-0" width={width} height={height} aria-hidden data-testid="map-markers">
            {markers.map((m, i) => {
              const q = toPx(m);
              return (
                <g key={i}>
                  <circle cx={q.x} cy={q.y} r={6} fill={m.colour} stroke="#fff" strokeWidth={2} />
                  <text x={q.x} y={q.y - 10} textAnchor="middle" fontSize="11" fontWeight="700" fill={m.colour} stroke="#fff" strokeWidth={3} paintOrder="stroke">
                    {m.label}
                  </text>
                </g>
              );
            })}
          </svg>
        ) : null}
        {shapes.length || drawn ? (
          <svg className="pointer-events-none absolute inset-0" width={width} height={height} aria-hidden data-testid="map-areas">
            {shapes.map((pts, i) => {
              const colour = AREA_COLOURS[i % AREA_COLOURS.length]!;
              const on = i === selectedArea && !drawing;
              const cx = pts.reduce((t, q) => t + q.x, 0) / (pts.length || 1);
              const cy = pts.reduce((t, q) => t + q.y, 0) / (pts.length || 1);
              return (
                <g key={i}>
                  <polygon points={pts.map((q) => `${q.x},${q.y}`).join(' ')} fill={colour} fillOpacity={on ? 0.22 : 0.12} stroke={colour} strokeWidth={on ? 3 : 2} />
                  <text x={cx} y={cy} textAnchor="middle" fontSize="12" fontWeight="700" fill={colour} stroke="#fff" strokeWidth={3} paintOrder="stroke">
                    {areas[i]!.name || `Area ${i + 1}`}
                  </text>
                  {on ? pts.map((q, j) => <circle key={j} cx={q.x} cy={q.y} r={6} fill="#fff" stroke={colour} strokeWidth={2} />) : null}
                </g>
              );
            })}
            {drawn ? (
              <g>
                {drawn.length >= 3 ? <polygon points={drawn.map((q) => `${q.x},${q.y}`).join(' ')} fill="#1f6feb" fillOpacity={0.1} stroke="none" /> : null}
                <polyline points={drawn.map((q) => `${q.x},${q.y}`).join(' ')} fill="none" stroke="#1f6feb" strokeWidth={2} strokeDasharray="6 4" />
                {drawn.map((q, j) => (
                  <circle key={j} cx={q.x} cy={q.y} r={j === 0 ? 7 : 5} fill={j === 0 ? '#1f6feb' : '#fff'} stroke="#1f6feb" strokeWidth={2} />
                ))}
              </g>
            ) : null}
          </svg>
        ) : null}
        {pin ? (
          <>
            <svg className="pointer-events-none absolute inset-0" width={width} height={height} aria-hidden>
              {bandsKm.map((km, i) => {
                const r = (km / roadFactor) * ppk;
                return (
                  <g key={i}>
                    <circle cx={pin.x} cy={pin.y} r={r} fill="#1f6feb" fillOpacity={i === 0 ? 0.12 : 0.05} stroke="#1f6feb" strokeWidth={2} strokeDasharray={i === 0 ? undefined : '6 4'} />
                    <text x={pin.x} y={pin.y - r + 14} textAnchor="middle" fontSize="12" fontWeight="700" fill="#0b3d91" stroke="#fff" strokeWidth={3} paintOrder="stroke">
                      {km} km
                    </text>
                  </g>
                );
              })}
            </svg>
            <div className="pointer-events-none absolute" style={{ left: pin.x, top: pin.y, transform: 'translate(-50%, -100%)' }}>
              <svg width="26" height="34" viewBox="0 0 24 32" aria-hidden>
                <path d="M12 0C5.4 0 0 5.4 0 12c0 9 12 20 12 20s12-11 12-20C24 5.4 18.6 0 12 0z" fill="#d1242f" stroke="#fff" strokeWidth="2" />
                <circle cx="12" cy="12" r="4.5" fill="#fff" />
              </svg>
            </div>
          </>
        ) : null}
        {/* full screen: a plain icon in the top-right corner, like online maps */}
        <button
          type="button"
          className="absolute right-2.5 top-2.5 flex h-10 w-10 items-center justify-center rounded-sm bg-white text-neutral-600 shadow-md hover:text-black"
          onClick={() => setFull((f) => !f)}
          aria-label={full ? 'Exit full screen' : 'Full screen'}
          title={full ? 'Exit full screen (Esc)' : 'Full screen'}
        >
          {full ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}
        </button>
        <div className="absolute bottom-6 right-2.5 flex w-10 flex-col overflow-hidden rounded-sm bg-white text-neutral-600 shadow-md">
          <button type="button" className="flex h-10 w-10 items-center justify-center hover:text-black" onClick={() => zoomBy(1)} aria-label="Zoom in" title="Zoom in">
            <Plus className="h-5 w-5" />
          </button>
          <span className="mx-2 h-px bg-neutral-200" aria-hidden />
          <button type="button" className="flex h-10 w-10 items-center justify-center hover:text-black" onClick={() => zoomBy(-1)} aria-label="Zoom out" title="Zoom out">
            <Minus className="h-5 w-5" />
          </button>
        </div>
        <span className="absolute bottom-0 right-0 bg-white/80 px-1 text-[10px] text-black">© OpenStreetMap contributors</span>
        {failed ? <p className="absolute inset-x-0 top-0 bg-warn px-2 py-1 text-sm font-semibold text-black">Part of the map is not saved yet (no internet?). You can still paste or type the latitude and longitude.</p> : null}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {drawing
          ? 'Click the map at each corner of the area, in order around it. Finish when the shape is done (3 corners or more). '
          : valid
            ? 'Drag the pin to the exact door, or click the map (a searched area puts it at the area’s centre). '
            : 'Search the area or drag and zoom, then click the store to set the location. '}
        {bandsKm.length ? `Rings show roughly how far each band reaches in a straight line (km ÷ road factor ${roadFactor}).` : null}
        {selectedArea !== null && !drawing && areas[selectedArea] ? ` Drag the white corners to reshape ${areas[selectedArea].name || 'the area'}.` : null}
      </p>
    </div>
  );
  return full ? createPortal(map, document.body) : map;
}
