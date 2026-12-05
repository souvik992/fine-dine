import {
  categoryKey,
  formatINR,
  isAddonSheet,
  matchMenuImport,
  menuReadiness,
  MENU_ADDON_CSV_TEMPLATE,
  MENU_CSV_TEMPLATE,
  newId,
  parseAddonRows,
  parseCsv,
  parseMenuRows,
  type FoodType,
  type MenuCsvProblem,
} from '@dinepos/shared';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Download, FileUp, RotateCcw } from 'lucide-react';
import readXlsxFile from 'read-excel-file/browser';
import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import { ApiError } from '../api/client.js';
import { useApp } from '../app-context.js';
import { bpToPercentText } from '../billing/money-input.js';
import { VegMark } from '../components/VegMark.js';
import { ErrorText, type AdminCatalog } from './common.js';

const MAX_BYTES = 900_000; // the server accepts 1 MB per request
const MAX_XLSX_BYTES = 5_000_000; // an Excel file is compressed; only its rows are sent

function saveText(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([String.fromCharCode(0xfeff) + text], { type: 'text/csv;charset=utf-8' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

interface Source {
  fileName: string;
  rows: string[][];
}

const cellText = (c: string | number | boolean | Date | null | undefined): string => (c === null || c === undefined ? '' : c instanceof Date ? c.toISOString().slice(0, 10) : String(c));

/** The sheets of a file: a CSV is one sheet; an Excel file gives each sheet with rows in it. */
async function readSheets(f: File): Promise<Array<{ name: string; rows: string[][] }>> {
  if (/\.xlsx$/i.test(f.name)) {
    const sheets = await readXlsxFile(f);
    return sheets
      .map((s) => ({ name: s.sheet, rows: s.data.map((r) => r.map(cellText)).filter((r) => r.some((c) => c.trim() !== '')) }))
      .filter((s) => s.rows.length > 0);
  }
  return [{ name: f.name, rows: parseCsv(await f.text()) }];
}

const foodOf = (i: { veg: boolean; egg?: boolean }): FoodType => (i.veg ? 'veg' : i.egg ? 'egg' : 'non-veg');

/**
 * Bulk upload (from TiffinPOS; sizes, add-on groups and other POS exports 2026-12-05): a dishes file and, if wanted,
 * an add-on groups file (CSV, or sheets of one Excel file). Every line is checked first, with Swiggy and Zomato's
 * rules; then all of it is saved in one go, or none. Dishes already on the menu are updated.
 */
export function MenuImport({ catalog }: { catalog: AdminCatalog }) {
  const { api } = useApp();
  const qc = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<Source | null>(null);
  const [groups, setGroups] = useState<Source | null>(null);
  const [importId, setImportId] = useState(newId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // Checked here against the files and the current menu; the server matches again inside one transaction.
  const preview = useMemo(() => {
    if (!items && !groups) return null;
    const it = items ? parseMenuRows(items.rows) : null;
    const gr = groups ? parseAddonRows(groups.rows) : null;
    const dishes = it?.items ?? [];
    const addonGroups = gr?.groups ?? [];
    const existing = {
      items: catalog.items.map((i) => ({ id: i.id, name: i.name, shortCode: i.shortCode, active: i.active, combo: !!i.combo })),
      addonGroupNames: catalog.addonGroups.map((g) => g.name),
    };
    const m = matchMenuImport({ items: dishes, addonGroups }, existing);
    const itemErrors: MenuCsvProblem[] = [...(it?.errors ?? []), ...m.problems.map((p) => ({ row: dishes[p.item - 1]?.row ?? 0, message: p.message }))].sort((a, b) => a.row - b.row);
    const groupErrors = gr?.errors ?? [];
    const warnings = menuReadiness(
      dishes,
      catalog.items.filter((i) => i.active).map((i) => ({ name: i.name, description: i.description ?? null, foodType: foodOf(i), sizes: i.variants.length })),
    );
    const known = new Set(catalog.categories.map((c) => categoryKey(c.name)));
    const newCategories = [...new Map(dishes.filter((i) => !known.has(categoryKey(i.category))).map((i) => [categoryKey(i.category), i.category])).values()];
    const updates = m.matches.filter(Boolean).length;
    const groupNames = new Set(catalog.addonGroups.map((g) => g.name.toLowerCase()));
    return { it, gr, dishes, addonGroups, matches: m.matches, itemErrors, groupErrors, warnings, newCategories, updates, newGroups: addonGroups.filter((g) => !groupNames.has(g.name.toLowerCase())).length };
  }, [items, groups, catalog]);

  const reset = () => {
    setItems(null);
    setGroups(null);
    setError(null);
    setImportId(newId());
  };

  const onFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = ''; // the same file can be chosen again after fixing it
    setDone(null);
    setError(null);
    for (const f of files) {
      if (!/\.(csv|txt|xlsx)$/i.test(f.name)) return setError(`${f.name}: choose a .csv or .xlsx file. An old .xls file: open it in Excel and save it as .xlsx.`);
      if (f.size > (/\.xlsx$/i.test(f.name) ? MAX_XLSX_BYTES : MAX_BYTES)) return setError(`${f.name} is too large. Split it into smaller files.`);
      let sheets: Array<{ name: string; rows: string[][] }>;
      try {
        sheets = await readSheets(f);
      } catch {
        return setError(`${f.name} could not be read. Save it again as .xlsx or "CSV UTF-8" and choose it again.`);
      }
      const label = (s: { name: string }) => (sheets.length > 1 ? `${f.name} › ${s.name}` : f.name);
      const addon = sheets.find((s) => isAddonSheet(s.rows[0] ?? []));
      const dish = sheets.find((s) => s !== addon);
      if (addon) setGroups({ fileName: label(addon), rows: addon.rows });
      if (dish) setItems({ fileName: label(dish), rows: dish.rows });
      if (!addon && !dish) return setError(`${f.name} has no rows.`);
    }
    setImportId(newId());
  };

  const blocked = !preview || preview.itemErrors.length > 0 || preview.groupErrors.length > 0 || preview.dishes.length + preview.addonGroups.length === 0;

  const doImport = async () => {
    if (!preview || blocked) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.command<{ imported: number; updated?: number; addonGroupsSaved?: number; categoriesCreated: number }>('ImportMenu', {
        importId,
        items: preview.dishes.map(({ row: _row, ...i }) => i),
        addonGroups: preview.addonGroups.map(({ row: _row, ...g }) => g),
      });
      const r = res.result;
      await Promise.all(['catalog', 'menu'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      reset();
      const parts = [
        `${r.imported} dish${r.imported === 1 ? '' : 'es'} added`,
        r.updated ? `${r.updated} updated` : null,
        r.addonGroupsSaved ? `${r.addonGroupsSaved} add-on group${r.addonGroupsSaved === 1 ? '' : 's'} saved` : null,
        r.categoriesCreated ? `${r.categoriesCreated} new categor${r.categoriesCreated === 1 ? 'y' : 'ies'} (set their kitchen station in the Categories tab)` : null,
      ].filter(Boolean);
      setDone(`${parts.join(', ')}. They sell at the POS now. To list them on Swiggy, Zomato and your website, open Settings › Online orders and send the menu.`);
    } catch (e) {
      const problems = e instanceof ApiError ? (e.details as { problems?: Array<{ item: number; message: string }> } | undefined)?.problems : undefined;
      setError(problems?.length ? `${e instanceof ApiError ? e.message : ''} ${problems.map((p) => `Row ${preview.dishes[p.item - 1]?.row ?? '?'}: ${p.message}`).join(' ')}` : e instanceof ApiError ? e.message : 'Could not import. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const what = preview
    ? [
        preview.dishes.length ? `${preview.dishes.length} dish${preview.dishes.length === 1 ? '' : 'es'}` : null,
        preview.addonGroups.length ? `${preview.addonGroups.length} add-on group${preview.addonGroups.length === 1 ? '' : 's'}` : null,
      ]
        .filter(Boolean)
        .join(' and ')
    : '';

  return (
    <div>
      <div className="mb-4 rounded-xl border border-border bg-card p-4 text-sm">
        <p className="font-semibold">Add or update many dishes at once from a spreadsheet, or move your menu from another POS.</p>
        <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-muted-foreground">
          <li>
            Download the templates, or export the menu from your old POS as Excel or CSV. Column names such as "Item Name", "Price", "Variation" or "Veg/Non-Veg" are understood.
          </li>
          <li>
            Dishes: one per line. Sizes in one cell (<span className="font-mono">Half:300|Full:520</span>), or one line per size with a "size" column. Add-on groups by name (<span className="font-mono">Spice level|Extras</span>).
          </li>
          <li>Add-on groups (optional): one line per option, with the group, min, max, price and description. An Excel file can have both as two sheets.</li>
          <li>Check the preview. A dish already on the menu (same code, else same name) is updated; blank cells keep what it has. Nothing is saved until every line is correct.</li>
        </ol>
        <div className="mt-3 flex flex-wrap gap-2">
          <button className="btn" onClick={() => saveText('dinepos-menu-template.csv', MENU_CSV_TEMPLATE)}>
            <Download className="h-4 w-4" /> Dishes template
          </button>
          <button className="btn" onClick={() => saveText('dinepos-addon-groups-template.csv', MENU_ADDON_CSV_TEMPLATE)}>
            <Download className="h-4 w-4" /> Add-on groups template
          </button>
          <button className="btn btn-primary" onClick={() => fileInput.current?.click()}>
            <FileUp className="h-4 w-4" /> Choose files
          </button>
          <input ref={fileInput} type="file" multiple accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" aria-label="Menu files" onChange={(e) => void onFiles(e)} />
          {preview ? (
            <button className="btn" onClick={reset}>
              <RotateCcw className="h-4 w-4" /> Start again
            </button>
          ) : null}
        </div>
      </div>

      {done ? (
        <p role="status" className="mb-3 rounded-lg bg-ok/15 p-3 text-sm font-semibold text-ok">
          {done}
        </p>
      ) : null}
      <ErrorText error={error} />

      {preview ? (
        <>
          <div className="mb-2 mt-3 flex items-start justify-between gap-4">
            <div className="text-sm">
              {items ? <FileLine label="Dishes" source={items} columns={preview.it?.columns ?? {}} ignored={preview.it?.ignored ?? []} /> : <p className="text-muted-foreground">Dishes: no file (add one with Choose files).</p>}
              {groups ? <FileLine label="Add-on groups" source={groups} columns={preview.gr?.columns ?? {}} ignored={preview.gr?.ignored ?? []} /> : null}
              <p className="mt-1">
                {preview.dishes.length - preview.updates} new, {preview.updates} to update
                {preview.addonGroups.length ? ` · ${preview.newGroups} new add-on group${preview.newGroups === 1 ? '' : 's'}, ${preview.addonGroups.length - preview.newGroups} to update` : ''}
                {preview.newCategories.length ? ` · new categories: ${preview.newCategories.join(', ')}` : ''}
                {preview.itemErrors.length + preview.groupErrors.length ? <span className="font-semibold text-danger"> · {preview.itemErrors.length + preview.groupErrors.length} problem(s) to fix</span> : null}
              </p>
            </div>
            <button className="btn btn-primary shrink-0" disabled={busy || blocked} onClick={() => void doImport()}>
              {busy ? 'Importing…' : `Import ${what}`}
            </button>
          </div>

          <Problems title="Dishes" list={preview.itemErrors} />
          <Problems title="Add-on groups" list={preview.groupErrors} />

          {preview.warnings.length ? (
            <div className="mb-3 rounded-xl border border-warn/50 bg-warn/10 p-3 text-sm" aria-label="Before Swiggy and Zomato">
              <p className="mb-1 flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-4 w-4" /> Before Swiggy and Zomato ({preview.warnings.length})
              </p>
              <p className="mb-1 text-xs text-muted-foreground">These dishes sell at the POS as they are. Fix these to list them on the delivery apps without being refused.</p>
              <ul className="max-h-40 overflow-y-auto">
                {preview.warnings.map((w, i) => (
                  <li key={i}>
                    {w.row ? <span className="font-semibold">Row {w.row}: </span> : null}
                    {w.message}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {preview.dishes.length ? (
            <table className="w-full rounded-xl border border-border bg-card text-sm" aria-label="Import preview">
              <thead>
                <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="px-3 py-2">Row</th>
                  <th className="px-3 py-2">Dish</th>
                  <th className="px-3 py-2">Code</th>
                  <th className="px-3 py-2">Category</th>
                  <th className="px-3 py-2">GST</th>
                  <th className="px-3 py-2 text-right">Price</th>
                  <th className="px-3 py-2">Add-on groups</th>
                  <th className="px-3 py-2"> </th>
                </tr>
              </thead>
              <tbody>
                {preview.dishes.slice(0, 200).map((i, idx) => (
                  <tr key={i.row} className="border-b border-border align-top last:border-0">
                    <td className="px-3 py-1.5 text-muted-foreground">{i.row}</td>
                    <td className="px-3 py-1.5">
                      <span className="flex items-center gap-2 font-semibold">
                        {i.foodType ? <VegMark veg={i.foodType === 'veg'} egg={i.foodType === 'egg'} /> : null}
                        {i.name}
                      </span>
                      {i.description ? <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{i.description}</span> : null}
                    </td>
                    <td className="px-3 py-1.5 font-mono">{i.shortCode ?? '—'}</td>
                    <td className="px-3 py-1.5">{i.category}</td>
                    <td className="px-3 py-1.5">{i.taxRateBp === null ? '—' : `${bpToPercentText(i.taxRateBp)}%`}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">
                      {i.sizes.length ? (
                        i.sizes.map((s) => (
                          <span key={s.name} className="block">
                            {s.name} {formatINR(s.pricePaise)}
                          </span>
                        ))
                      ) : i.pricePaise === null ? '—' : formatINR(i.pricePaise)}
                    </td>
                    <td className="px-3 py-1.5 text-xs">{i.addonGroups.join(', ') || '—'}</td>
                    <td className="px-3 py-1.5 text-xs font-semibold">{preview.matches[idx] ? <span className="text-muted-foreground">Update</span> : <span className="text-ok">New</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {preview.dishes.length > 200 ? <p className="mt-2 text-xs text-muted-foreground">Showing the first 200 of {preview.dishes.length}.</p> : null}

          {preview.addonGroups.length ? (
            <ul className="mt-3 grid grid-cols-2 gap-2 text-sm" aria-label="Add-on groups preview">
              {preview.addonGroups.map((g) => (
                <li key={g.row} className="rounded-xl border border-border bg-card p-3">
                  <span className="block font-semibold">{g.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {g.minSelect > 0 ? `Choose ${g.minSelect === g.maxSelect ? g.minSelect : `${g.minSelect}–${g.maxSelect}`}` : `Optional, up to ${g.maxSelect}`} ·{' '}
                    {g.addons.map((a) => `${a.name}${a.pricePaise ? ` +${formatINR(a.pricePaise)}` : ''}`).join(', ')}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function FileLine({ label, source, columns, ignored }: { label: string; source: Source; columns: Record<string, string | undefined>; ignored: string[] }) {
  const read = Object.entries(columns).filter(([, h]) => h);
  return (
    <p>
      <span className="font-semibold">
        {label}: {source.fileName}
      </span>
      <span className="block text-xs text-muted-foreground">
        Read: {read.map(([f, h]) => (h!.toLowerCase().replace(/[^a-z0-9]/g, '') === f.toLowerCase() ? h : `${h} → ${f}`)).join(', ')}
        {ignored.length ? ` · Not used: ${ignored.join(', ')}` : ''}
      </span>
    </p>
  );
}

function Problems({ title, list }: { title: string; list: MenuCsvProblem[] }) {
  if (!list.length) return null;
  return (
    <ul className="mb-3 max-h-48 overflow-y-auto rounded-xl border border-danger/40 bg-danger/5 p-3 text-sm" aria-label={`${title} problems`}>
      {list.map((e, i) => (
        <li key={i}>
          <span className="font-semibold">
            {title}, row {e.row}:
          </span>{' '}
          {e.message}
        </li>
      ))}
    </ul>
  );
}
