'use client';

import { useEffect } from 'react';
import { Button } from '@/components/ui';

/** Error state: the reason in plain words and a "Try again" button. */
export default function ContactsError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div role="alert" className="mx-auto flex max-w-design flex-col items-start gap-3 rounded-lg border border-danger-line bg-danger-faint p-4">
      <h1 className="text-md font-semibold text-danger-strong">We couldn&apos;t load your contacts</h1>
      <p className="text-base text-ink-700">Something went wrong on our side, or your connection dropped. Your contacts are safe.</p>
      <Button onClick={() => retry()}>Try again</Button>
    </div>
  );
}
