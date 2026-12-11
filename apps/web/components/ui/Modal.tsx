'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { Button } from './Button';
import { cn } from './cn';

/** ❖ Modal — a native <dialog>, opened when mounted. Escape or "Close" calls onClose. */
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
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-label={title}
      className={cn('m-auto w-full rounded-lg border border-line bg-surface p-0 text-ink backdrop:bg-ink/40', wide ? 'max-w-2xl' : 'max-w-lg')}
    >
      <div className="flex items-center justify-between border-b border-line px-5 py-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        <Button size="sm" onClick={onClose}>
          Close
        </Button>
      </div>
      <div className="flex max-h-[75vh] flex-col gap-3 overflow-y-auto px-5 py-4 [&>*]:shrink-0">{children}</div>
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
