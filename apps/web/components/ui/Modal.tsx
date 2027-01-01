'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button } from './Button';
import { cn } from './cn';

/** ❖ Modal — a native <dialog>, opened when mounted. Escape or the close button calls onClose. */
export function Modal({
  title,
  onClose,
  children,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // Whatever had the focus when the dialog was asked for gets it back when the dialog goes away.
  const [opener] = useState(() => (typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null)));
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      // Typing can start at once: the first text field takes the focus (else the first choice), not the close button.
      const field = (selector: string) => dialog.querySelector<HTMLElement>(`[data-modal-body] :is(${selector}):not(:disabled)`);
      (field('input:not([type=hidden], [type=checkbox], [type=radio], [type=file], [type=date]), textarea') ?? field('select'))?.focus();
    }
    return () => {
      // Next.js keeps the page you leave mounted but hidden. A modal dialog left open there cannot be seen and
      // still blocks every click on the new page, so it is closed (which calls onClose, below).
      dialog?.close();
      if (opener?.isConnected) opener.focus();
    };
  }, [opener]);
  return (
    <dialog
      ref={ref}
      // A close event can arrive after the dialog was opened again (development runs effects twice).
      onClose={() => {
        if (!ref.current?.open) onClose();
      }}
      aria-label={title}
      className={cn('m-auto w-full rounded-lg border border-line bg-surface p-0 text-ink backdrop:bg-ink/40', wide ? 'max-w-2xl' : 'max-w-lg')}
    >
      <div className="flex items-center justify-between border-b border-line px-5 py-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close" title="Close (Esc)" leadingIcon={<X size={16} />} className="px-1" />
      </div>
      <div data-modal-body className="relative flex max-h-[75vh] flex-col gap-3 overflow-y-auto px-5 py-4 [&>*]:shrink-0">{children}</div>
    </dialog>
  );
}

/** A form field with its visible label above it. */
export function Labeled({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={cn('flex flex-col gap-1', className)}>
      <span className="text-sm font-medium text-ink-700">{label}</span>
      {children}
    </label>
  );
}

/** Text-input classes from the design tokens, without a width: add one (w-64, min-w-0 flex-1…). */
export const fieldBase =
  'h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring disabled:bg-surface-subtle';
/** Full-width text input (inside forms and grids). */
export const fieldClass = `${fieldBase} w-full`;
