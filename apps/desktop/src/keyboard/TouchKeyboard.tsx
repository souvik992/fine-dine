import { ArrowBigUp, ChevronDown, CornerDownLeft, Delete } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

// The on-screen keyboard for touch POS machines (Settings › Outlet & bills › Touch keyboard, or This terminal), as POS
// systems do it: a box that takes only numbers opens a number pad beside it, showing the box's name and what is typed;
// any other text box opens a full keyboard docked to the bottom of the screen (or the top, when the box is low down).
// Every box in DinePOS gets it without changes of its own; a part with its own keypad (Settle) opts out with
// `data-no-touch-keyboard`; a card the number pad should sit beside (not a dialog) carries `data-touch-anchor`. Keys never take the focus, so the box keeps its cursor and a real keyboard still works.

type Target = HTMLInputElement | HTMLTextAreaElement;
type Layer = 'abc' | 'ABC' | 'sym';

const TEXT_TYPES = new Set(['', 'text', 'search', 'email', 'tel', 'url', 'password', 'number']);

function eligible(el: EventTarget | null): el is Target {
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled && !el.closest('[data-no-touch-keyboard]');
  if (!(el instanceof HTMLInputElement)) return false;
  return TEXT_TYPES.has(el.type) && !el.readOnly && !el.disabled && !el.closest('[data-no-touch-keyboard]');
}

/** Number pad for this box? (inputMode numeric or decimal, type number or tel) */
function numberMode(el: Target): 'decimal' | 'numeric' | 'tel' | null {
  const mode = (el.dataset.touchInputmode ?? el.getAttribute('inputmode') ?? '').toLowerCase();
  if (el instanceof HTMLInputElement && el.type === 'number') return 'decimal';
  if (el instanceof HTMLInputElement && el.type === 'tel') return 'tel';
  if (mode === 'decimal' || mode === 'numeric' || mode === 'tel') return mode;
  return null;
}

/** The box's name for the pad's heading: its label, aria-label or placeholder. */
function labelOf(el: Target): string {
  const own = el.getAttribute('aria-label');
  if (own) return own;
  const byFor = el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null;
  const wrap = el.closest('label');
  const text = (byFor ?? wrap)?.textContent?.trim();
  return text || el.placeholder || 'Enter a number';
}

/** Sets the box's value as typing would (React sees an input event): the prototype's setter, as React tracks the own one. */
function setValue(el: Target, value: string, caret?: number) {
  const proto: object = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Reflect.set(proto, 'value', value, el);
  if (caret !== undefined) {
    try {
      el.setSelectionRange(caret, caret);
    } catch {
      /* type=number has no cursor */
    }
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function selection(el: Target): [number, number] {
  try {
    if (el.selectionStart !== null && el.selectionEnd !== null) return [el.selectionStart, el.selectionEnd];
  } catch {
    /* type=number */
  }
  return [el.value.length, el.value.length];
}

function type(el: Target, text: string) {
  const [a, b] = selection(el);
  const next = el.value.slice(0, a) + text + el.value.slice(b);
  if (el.maxLength > 0 && next.length > el.maxLength) return;
  setValue(el, next, a + text.length);
}

function backspace(el: Target) {
  const [a, b] = selection(el);
  if (a !== b) return setValue(el, el.value.slice(0, a) + el.value.slice(b), a);
  if (a === 0) return;
  setValue(el, el.value.slice(0, a - 1) + el.value.slice(a), a - 1);
}

/** Enter, as the real key: the box's own Enter handling first, else a new line (notes) or the form's submit. */
function enter(el: Target) {
  const ev = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true });
  const handled = !el.dispatchEvent(ev);
  el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
  if (handled) return;
  if (el instanceof HTMLTextAreaElement) return type(el, '\n');
  el.form?.requestSubmit();
}

/** A key: pressing it never moves the focus away from the box. */
function Key({ onPress, children, className = '', label, wide }: { onPress: () => void; children: ReactNode; className?: string; label?: string; wide?: string }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      className={`flex select-none items-center justify-center rounded-xl border border-border bg-card text-lg font-semibold shadow-[0_1px_0_var(--border)] active:translate-y-px active:bg-secondary ${wide ?? ''} ${className}`}
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onPress}
    >
      {children}
    </button>
  );
}

const ROWS: Record<Layer, string[][]> = {
  abc: ['1234567890'.split(''), 'qwertyuiop'.split(''), 'asdfghjkl'.split(''), 'zxcvbnm'.split('')],
  ABC: ['1234567890'.split(''), 'QWERTYUIOP'.split(''), 'ASDFGHJKL'.split(''), 'ZXCVBNM'.split('')],
  sym: ['1234567890'.split(''), ['-', '/', ':', ';', '(', ')', '₹', '&', '@', '"'], ['.', ',', '?', '!', "'", '#', '%', '+', '='], ['*', '_', '<', '>', '[', ']', '|']],
};

function TextKeys({ el, onHide }: { el: Target; onHide: () => void }) {
  const [layer, setLayer] = useState<Layer>('abc');
  const press = (k: string) => {
    type(el, k);
    if (layer === 'ABC') setLayer('abc'); // Shift is for one letter
  };
  const rows = ROWS[layer];
  return (
    <div className="space-y-1.5" role="group" aria-label="On-screen keyboard">
      {rows.slice(0, 3).map((row, i) => (
        <div key={i} className="flex justify-center gap-1.5">
          {row.map((k) => (
            <Key key={k} onPress={() => press(k)} className="h-12 flex-1 basis-0">
              {k}
            </Key>
          ))}
        </div>
      ))}
      <div className="flex justify-center gap-1.5">
        <Key
          onPress={() => setLayer(layer === 'abc' ? 'ABC' : layer === 'ABC' ? 'abc' : 'abc')}
          label="Shift"
          className={`h-12 flex-[1.5] basis-0 ${layer === 'ABC' ? 'border-primary bg-primary/10 text-primary' : ''}`}
        >
          {layer === 'sym' ? 'abc' : <ArrowBigUp className="h-5 w-5" />}
        </Key>
        {rows[3]!.map((k) => (
          <Key key={k} onPress={() => press(k)} className="h-12 flex-1 basis-0">
            {k}
          </Key>
        ))}
        <Key onPress={() => backspace(el)} label="Delete" className="h-12 flex-[1.5] basis-0">
          <Delete className="h-5 w-5" />
        </Key>
      </div>
      <div className="flex justify-center gap-1.5">
        <Key onPress={() => setLayer(layer === 'sym' ? 'abc' : 'sym')} label={layer === 'sym' ? 'Letters' : 'Symbols'} className="h-12 flex-[1.5] basis-0 text-base">
          {layer === 'sym' ? 'ABC' : '?123'}
        </Key>
        <Key onPress={() => type(el, ',')} className="h-12 flex-1 basis-0">
          ,
        </Key>
        <Key onPress={() => type(el, ' ')} label="Space" className="h-12 flex-[5] basis-0 text-sm font-medium text-muted-foreground">
          space
        </Key>
        <Key onPress={() => type(el, '.')} className="h-12 flex-1 basis-0">
          .
        </Key>
        <Key onPress={() => type(el, '@')} className="h-12 flex-1 basis-0">
          @
        </Key>
        <Key onPress={() => enter(el)} label="Enter" className="h-12 flex-[1.5] basis-0 border-primary bg-primary text-primary-foreground active:bg-primary/90">
          <CornerDownLeft className="h-5 w-5" />
        </Key>
        <Key onPress={onHide} label="Hide keyboard" className="h-12 flex-1 basis-0">
          <ChevronDown className="h-5 w-5" />
        </Key>
      </div>
    </div>
  );
}

function NumberKeys({ el, mode, onHide }: { el: Target; mode: 'decimal' | 'numeric' | 'tel'; onHide: () => void }) {
  const extra = mode === 'decimal' ? '.' : mode === 'tel' ? '+' : '00';
  const k = 'h-14 text-2xl';
  return (
    <div className="grid grid-cols-4 gap-2" role="group" aria-label="Number pad">
      {['7', '8', '9'].map((d) => <Key key={d} onPress={() => type(el, d)} className={k}>{d}</Key>)}
      <Key onPress={() => backspace(el)} label="Delete" className={k}>
        <Delete className="h-6 w-6" />
      </Key>
      {['4', '5', '6'].map((d) => <Key key={d} onPress={() => type(el, d)} className={k}>{d}</Key>)}
      <Key onPress={() => setValue(el, '', 0)} label="Clear" className="h-14 text-sm uppercase tracking-wide text-muted-foreground">
        Clear
      </Key>
      {['1', '2', '3'].map((d) => <Key key={d} onPress={() => type(el, d)} className={k}>{d}</Key>)}
      <Key onPress={() => enter(el)} label="Enter" className="row-span-2 h-auto border-primary bg-primary text-base text-primary-foreground active:bg-primary/90">
        <span className="flex flex-col items-center gap-1">
          <CornerDownLeft className="h-6 w-6" /> Enter
        </span>
      </Key>
      <Key onPress={() => type(el, '0')} className={`${k} col-span-2`}>
        0
      </Key>
      <Key onPress={() => type(el, extra)} className={k}>
        {extra}
      </Key>
      <button type="button" tabIndex={-1} className="col-span-4 mt-0.5 flex h-8 items-center justify-center gap-1 rounded-lg text-xs font-semibold text-muted-foreground" onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()} onClick={onHide}>
        <ChevronDown className="h-4 w-4" /> Hide
      </button>
    </div>
  );
}

const PAD_W = 300;
const PAD_H = 330;

/** Mounted once at the root; does nothing unless `enabled`. */
export function TouchKeyboard({ enabled }: { enabled: boolean }) {
  const [el, setEl] = useState<Target | null>(null);
  const [, setTick] = useState(0);
  const panel = useRef<HTMLDivElement>(null);

  const release = useCallback((t: Target | null) => {
    if (!t) return;
    // give the box back its own input mode (it was "none" so Windows' touch keyboard stayed away)
    const before = t.dataset.touchInputmode;
    if (before !== undefined) {
      if (before) t.setAttribute('inputmode', before);
      else t.removeAttribute('inputmode');
      delete t.dataset.touchInputmode;
    }
  }, []);

  const open = useCallback((t: Target) => {
    if (t.dataset.touchInputmode === undefined) {
      t.dataset.touchInputmode = t.getAttribute('inputmode') ?? '';
      t.setAttribute('inputmode', 'none');
    }
    setEl((prev) => {
      if (prev && prev !== t) release(prev);
      return t;
    });
  }, [release]);

  const hide = useCallback(() => {
    setEl((prev) => {
      release(prev);
      return null;
    });
  }, [release]);

  useEffect(() => {
    if (!enabled) {
      hide();
      return;
    }
    const onFocusIn = (e: FocusEvent) => {
      if (eligible(e.target)) open(e.target);
      else if (!panel.current?.contains(e.target as Node)) hide();
    };
    const onFocusOut = (e: FocusEvent) => {
      // focus left the box for nothing focusable (a tap on the page): close; focusin handles a move to another box
      if (!e.relatedTarget) setTimeout(() => { if (!eligible(document.activeElement)) hide(); }, 0);
    };
    // tapping the box again after Hide opens it again
    const onPointerDown = (e: PointerEvent) => {
      if (eligible(e.target) && e.target === document.activeElement) open(e.target);
    };
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    if (eligible(document.activeElement)) open(document.activeElement);
    return () => {
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [enabled, open, hide]);

  // the box went away (a dialog closed): so does the keyboard
  useEffect(() => {
    if (!el) return;
    const id = setInterval(() => { if (!el.isConnected) hide(); }, 400);
    return () => clearInterval(id);
  }, [el, hide]);

  // follow the box as the page scrolls or the window changes size
  useEffect(() => {
    if (!el) return;
    const again = () => setTick((n) => n + 1);
    window.addEventListener('scroll', again, true);
    window.addEventListener('resize', again);
    el.addEventListener('input', again);
    return () => {
      window.removeEventListener('scroll', again, true);
      window.removeEventListener('resize', again);
      el.removeEventListener('input', again);
    };
  }, [el]);

  const mode = el ? numberMode(el) : null;
  useLayoutEffect(() => {
    if (!el) return;
    // a box hidden under the docked keyboard is brought into view
    if (!mode) el.scrollIntoView({ block: 'nearest' });
  }, [el, mode]);

  if (!enabled || !el) return null;

  const r = el.getBoundingClientRect();
  const stop = { onPointerDown: (e: React.PointerEvent) => { e.preventDefault(); e.stopPropagation(); }, onMouseDown: (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); } };

  if (mode) {
    // in a dialog or a card marked `data-touch-anchor` (Start the day): beside it, top edges level, so its buttons stay in view; else under
    // the box, or over it near the bottom
    const dialog = (el.closest('[data-touch-anchor]') ?? el.closest('[aria-modal="true"]')?.firstElementChild)?.getBoundingClientRect();
    const clampTop = (t: number) => Math.min(Math.max(8, t), window.innerHeight - PAD_H - 8);
    let top: number;
    let left: number;
    if (dialog && dialog.right + 12 + PAD_W <= window.innerWidth - 8) {
      [left, top] = [dialog.right + 12, clampTop(dialog.top)];
    } else if (dialog && dialog.left - 12 - PAD_W >= 8) {
      [left, top] = [dialog.left - 12 - PAD_W, clampTop(dialog.top)];
    } else {
      const below = r.bottom + 8 + PAD_H <= window.innerHeight;
      top = below ? r.bottom + 8 : Math.max(8, r.top - 8 - PAD_H);
      left = Math.min(Math.max(8, r.left), window.innerWidth - PAD_W - 8);
    }
    const shown = el instanceof HTMLInputElement && el.type === 'password' ? '•'.repeat(el.value.length) : el.value;
    return (
      <div
        ref={panel}
        {...stop}
        className="touch-kb-in fixed z-[90] rounded-2xl border border-border bg-secondary/95 p-2.5 shadow-2xl backdrop-blur"
        style={{ top, left, width: PAD_W }}
        data-testid="touch-number-pad"
      >
        <div className="mb-2 rounded-xl bg-card px-3 py-2">
          <p className="truncate text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{labelOf(el)}</p>
          <p className="h-8 truncate text-right text-2xl font-bold tabular-nums">{shown || <span className="text-muted-foreground/50">0</span>}</p>
        </div>
        <NumberKeys el={el} mode={mode} onHide={hide} />
      </div>
    );
  }

  const KB_H = 300;
  const atTop = r.bottom > window.innerHeight - KB_H - 8 && r.top > KB_H + 8;
  return (
    <div
      ref={panel}
      {...stop}
      className={`touch-kb-in fixed inset-x-0 z-[90] border-border bg-secondary/95 px-3 py-2.5 shadow-[0_-8px_30px_rgb(0_0_0/0.12)] backdrop-blur ${atTop ? 'top-0 border-b' : 'bottom-0 border-t'}`}
      data-testid="touch-keyboard"
    >
      <div className="mx-auto max-w-4xl">
        <TextKeys el={el} onHide={hide} />
      </div>
    </div>
  );
}
