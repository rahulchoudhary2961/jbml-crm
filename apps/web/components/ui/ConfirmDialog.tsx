'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from './Button';

export interface ConfirmOptions {
  /** The verb on the confirming button, e.g. "Delete". Defaults to the first word of the question. */
  confirmLabel?: string;
  cancelLabel?: string;
}

interface Ask extends ConfirmOptions {
  message: string;
  resolve: (ok: boolean) => void;
}

let current: Ask | null = null;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
const set = (next: Ask | null) => {
  current = next;
  listeners.forEach((fn) => fn());
};

/** Questions that start by removing or discarding something get the danger button. */
const RISKY = /^(delete|remove|cancel|discard|leave|stop|merge|empty|destroy|reset)\b/i;

/**
 * Asks before something that is hard to undo, in place of window.confirm. The first sentence of the message is the
 * question (the dialog's title); the rest explains what happens. Resolves to true only on the confirming button.
 */
export function confirmAction(message: string, options: ConfirmOptions = {}): Promise<boolean> {
  current?.resolve(false);
  return new Promise((resolve) => set({ message, resolve, ...options }));
}

/** Renders the pending confirmation. Mounted once, in the workspace layout. */
export function ConfirmHost() {
  const ask = useSyncExternalStore(subscribe, () => current, () => null);
  return ask ? <ConfirmDialog key={ask.message} ask={ask} /> : null;
}

function ConfirmDialog({ ask }: { ask: Ask }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      dialog?.close();
      if (opener?.isConnected) opener.focus();
    };
  }, [opener]);

  const answer = (ok: boolean) => {
    set(null);
    ask.resolve(ok);
  };
  const cut = ask.message.search(/(?<=[?])\s/);
  const title = cut > 0 ? ask.message.slice(0, cut) : ask.message;
  const body = cut > 0 ? ask.message.slice(cut + 1) : '';
  const verb = ask.confirmLabel ?? (RISKY.test(title) ? title.split(' ')[0] : 'Continue');
  const risky = RISKY.test(verb);

  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        answer(false);
      }}
      aria-labelledby="confirm-title"
      aria-describedby={body ? 'confirm-body' : undefined}
      className="m-auto w-full max-w-96 rounded-lg border border-line bg-surface p-0 text-ink shadow-sm backdrop:bg-ink/40"
    >
      <div className="flex flex-col gap-2 px-5 pt-4">
        <h2 id="confirm-title" className="text-lg font-semibold">{title}</h2>
        {body && <p id="confirm-body" className="text-base text-ink-700">{body}</p>}
      </div>
      <div className="flex justify-end gap-2 px-5 py-4">
        {/* The safe choice has the focus, so Enter by habit does no harm. */}
        <Button autoFocus onClick={() => answer(false)}>
          {ask.cancelLabel ?? (verb === 'Cancel' ? 'Keep it' : 'Cancel')}
        </Button>
        <Button variant={risky ? 'danger' : 'primary'} onClick={() => answer(true)}>
          {verb}
        </Button>
      </div>
    </dialog>
  );
}
