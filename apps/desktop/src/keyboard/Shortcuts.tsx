import { Keyboard, X } from 'lucide-react';
import { useEffect, useState } from 'react';

// Keyboard shortcuts, as POS systems do them: fixed keys for the main buttons, the same on every visit so cashiers learn
// them. A button takes a key with `data-shortcut="F2"` (pressed here) or is handled by its own screen (F8–F10 on the
// order screen). Only buttons that can be seen answer, and with a dialog open only the dialog's own.
// The list: Settings › Outlet & bills › Keyboard shortcuts, or F1 anywhere.

/** "Ctrl+M", "F2", "Shift+F3": the key pressed, written as the buttons carry it. */
export function comboOf(e: KeyboardEvent): string | null {
  const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(key)) return null;
  if (!/^F\d{1,2}$/.test(key) && !e.ctrlKey && !e.altKey) return null; // plain letters type; only F keys and Ctrl/Alt combos
  return `${e.ctrlKey ? 'Ctrl+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Shift+' : ''}${key}`;
}

const visible = (el: HTMLElement) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';

/** Where keys apply: the top dialog when one is open, else the page. */
function scope(): ParentNode {
  const dialogs = [...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')].filter(visible);
  return dialogs.at(-1) ?? document;
}

/** Every shortcut, by screen (keep in step with the `data-shortcut` attributes and the order screen's own keys). */
export const SHORTCUTS: Array<{ title: string; rows: Array<[key: string, what: string]> }> = [
  {
    title: 'Tables (floor)',
    rows: [
      ['F2', 'New takeaway order'],
      ['F3', 'New delivery order'],
      ['F4', 'Online orders'],
      ['F5', 'Reservations'],
      ['F6', 'Bills'],
      ['F7', 'Cash drawer'],
      ['Ctrl+M', 'Menu on/off'],
      ['Ctrl+K', 'Stock'],
      ['Ctrl+E', 'Reports'],
      ['Ctrl+D', 'Day end'],
      ['Ctrl+F', 'Find a table'],
      ['Ctrl+,', 'Settings'],
      ['Ctrl+L', 'Lock the screen'],
    ],
  },
  {
    title: 'Order screen',
    rows: [
      ['F8', 'Order / send to kitchen'],
      ['F9', 'Print the bill'],
      ['F10', 'Take the payment'],
      ['F2', 'Move to another table'],
      ['F3', 'Merge tables'],
      ['F4', 'Split the bill'],
      ['F5', 'Move items'],
      ['F6', 'Release the table / cancel the order'],
      ['Code + Enter', 'Add a dish by its short code'],
      ['+  /  −', 'More or less of the selected line'],
      ['Delete', 'Remove the selected line'],
      ['Alt+↑  /  Alt+↓', 'Select the line above or below'],
      ['Esc', 'Back to the tables'],
    ],
  },
  {
    title: 'Everywhere',
    rows: [
      ['Enter', 'Confirm or save'],
      ['Esc', 'Close the dialog'],
      ['Tab', 'Next box or button'],
      ['F1', 'This list'],
    ],
  },
];

function Kbd({ k }: { k: string }) {
  if (k.includes(' ')) {
    return <span className="text-xs font-bold text-muted-foreground">{k}</span>;
  }
  return (
    <span className="flex shrink-0 justify-end gap-1">
      {(k === 'Ctrl+,' ? ['Ctrl', ','] : k.split('+')).map((p) => (
        <kbd key={p} className="min-w-7 rounded-md border border-b-2 border-border bg-card px-1.5 py-0.5 text-center font-sans text-xs font-bold">
          {p}
        </kbd>
      ))}
    </span>
  );
}

/** The list of shortcuts, in a pop-up. */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'F1') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" onClick={onClose}>
      <div className="update-pop flex max-h-[calc(100dvh-2rem)] w-full max-w-2xl flex-col rounded-2xl border border-border bg-card shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3 border-b border-border px-5 py-3">
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-primary/10 text-primary">
            <Keyboard className="h-5 w-5" />
          </span>
          <div className="flex-1">
            <h2 className="font-display text-lg leading-tight">Keyboard shortcuts</h2>
            <p className="text-xs text-muted-foreground">Press F1 on any screen to see this list.</p>
          </div>
          <button type="button" className="btn h-9 w-9 px-0" onClick={onClose} aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="grid gap-x-8 overflow-y-auto px-5 py-3 md:grid-cols-2">
          {SHORTCUTS.map((g) => (
            <section key={g.title} className={g.title === 'Tables (floor)' ? 'md:row-span-2' : ''}>
              <p className="mb-1 mt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{g.title}</p>
              <ul className="divide-y divide-border">
                {g.rows.map(([k, what]) => (
                  <li key={k + what} className="flex items-center justify-between gap-4 py-1.5 text-sm">
                    <span>{what}</span>
                    <Kbd k={k} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Mounted once at the root: presses the button for its key; F1 shows the list. */
export function Shortcuts() {
  const [help, setHelp] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat) return;
      const combo = comboOf(e);
      if (!combo) return;
      if (combo === 'F1') {
        e.preventDefault();
        setHelp((h) => !h);
        return;
      }
      const target = [...scope().querySelectorAll<HTMLElement>(`[data-shortcut="${CSS.escape(combo)}"]`)].find(
        (el) => visible(el) && !(el as HTMLButtonElement).disabled,
      );
      if (!target) return;
      e.preventDefault();
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) target.focus();
      else target.click();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return help ? <ShortcutsDialog onClose={() => setHelp(false)} /> : null;
}
