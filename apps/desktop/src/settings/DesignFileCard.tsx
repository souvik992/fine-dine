// An uploaded bill or KOT design file (the quickPOS formats): what is in use, Upload, and back to the standard layout.
// The server checks the file; the live preview beside the form shows the result or what is wrong with it.
import type { PrintDesign } from '@dinepos/shared';
import { FileUp, LayoutTemplate, RotateCcw } from 'lucide-react';
import { useRef, useState, type ChangeEvent } from 'react';
import { ApiError } from '../api/client.js';

const KINDS = {
  bill: { ext: '.tiffinreceipt', maxKb: 64, what: 'bill template', standard: 'the standard bill (the choices below)' },
  kot: { ext: '.tiffinkot', maxKb: 32, what: 'KOT template', standard: 'the standard KOT (the choices below)' },
} as const;

/** The list of problems the server found in a design file (SetConfig / preview), or null. */
export function designProblems(err: unknown): { message: string; errors: string[] } | null {
  if (!(err instanceof ApiError)) return null;
  const errors = (err.details as { errors?: unknown } | undefined)?.errors;
  return Array.isArray(errors) ? { message: err.message, errors: errors.filter((e): e is string => typeof e === 'string') } : null;
}

export function DesignProblems({ error }: { error: unknown }) {
  const p = designProblems(error);
  if (!p) return null;
  return (
    <div role="alert" className="rounded-lg border border-danger/30 bg-danger/5 p-3 text-sm text-danger">
      <p className="font-semibold">{p.message}</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
        {p.errors.map((e) => (
          <li key={e}>{e}</li>
        ))}
      </ul>
    </div>
  );
}

export function DesignFileCard({ kind, design, onChange }: { kind: 'bill' | 'kot'; design: PrintDesign | null; onChange: (d: PrintDesign | null) => void }) {
  const k = KINDS[kind];
  const input = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const choose = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (!f.name.toLowerCase().endsWith(k.ext)) return setProblem(`Choose a ${k.what} file: its name ends in ${k.ext}.`);
    if (f.size > k.maxKb * 1024) return setProblem(`That file is larger than ${k.maxKb} KB. Is it the right file?`);
    setProblem(null);
    void f.text().then((text) => onChange({ name: f.name.replace(/\.[^.]+$/, '').slice(0, 60) || 'Design', description: null, fileName: f.name, text, uploadedAt: '' }));
  };

  return (
    <fieldset className="rounded-xl border border-border bg-card p-5">
      <legend className="px-1 text-sm font-bold">{kind === 'bill' ? 'Bill template' : 'KOT template'}</legend>
      <div className="flex items-start gap-4">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-secondary text-foreground">
          <LayoutTemplate className="h-5 w-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          {design ? (
            <>
              <p className="font-bold">{design.name}</p>
              <p className="text-xs text-muted-foreground">
                {design.fileName}
                {design.uploadedAt ? ` · uploaded ${new Date(design.uploadedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}` : ' · not saved yet'}
              </p>
              {design.description ? <p className="mt-1 text-sm text-foreground/80">{design.description}</p> : null}
              <p className="mt-2 text-xs text-muted-foreground">
                {kind === 'bill'
                  ? 'New bills print with this template. The logo and footer lines below are used where the template asks for them.'
                  : 'New KOTs print with this template; the choices below are not used while it is on.'}
              </p>
            </>
          ) : (
            <>
              <p className="font-bold">Standard layout</p>
              <p className="text-xs text-muted-foreground">
                Printing {k.standard}. Upload a {k.ext} file (the same files quickPOS uses) to print your own layout.
              </p>
            </>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="btn h-9" onClick={() => input.current?.click()}>
              <FileUp className="h-4 w-4" /> {design ? 'Upload another' : `Upload ${k.what}`}
            </button>
            {design ? (
              <button type="button" className="btn h-9" onClick={() => onChange(null)}>
                <RotateCcw className="h-4 w-4" /> Use standard layout
              </button>
            ) : null}
            <input ref={input} type="file" accept={k.ext} className="hidden" aria-label={`${k.what} file`} onChange={choose} />
          </div>
          {problem ? (
            <p role="alert" className="mt-2 text-xs font-semibold text-danger">
              {problem}
            </p>
          ) : null}
        </div>
      </div>
    </fieldset>
  );
}
