import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** A dialog over the terminal (the terminal's own Modal is not shared with add-ons). No onClose: it cannot be closed. */
export function Modal({ title, onClose, wide, children }: { title: string; onClose?: () => void; wide?: boolean; children: ReactNode }) {
  return createPortal(
    <div className="edc:fixed edc:inset-0 edc:z-50 edc:flex edc:items-center edc:justify-center edc:bg-black/40 edc:p-4" role="presentation">
      <div role="dialog" aria-modal="true" aria-label={title} className={`edc:max-h-[90vh] edc:w-full edc:overflow-y-auto edc:rounded-2xl edc:border edc:border-border edc:bg-card edc:p-5 edc:shadow-2xl ${wide ? 'edc:max-w-xl' : 'edc:max-w-md'}`}>
        <div className="edc:mb-4 edc:flex edc:items-center edc:gap-2">
          <h2 className="edc:font-display edc:text-xl edc:font-semibold">{title}</h2>
          {onClose ? (
            <button className="btn edc:ml-auto edc:h-9 edc:w-9 edc:px-0" onClick={onClose} aria-label="Close">
              <X className="edc:h-4 edc:w-4" />
            </button>
          ) : null}
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}
