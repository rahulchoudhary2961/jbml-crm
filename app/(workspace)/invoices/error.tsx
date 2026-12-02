'use client';

import { useEffect } from 'react';
import { Button } from '@/components/ui';

/** Error state: reason and retry button. */
export default function InvoicesError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div role="alert" className="mx-auto flex max-w-design flex-col items-start gap-3 rounded-lg border border-danger-line bg-danger-faint p-4">
      <h1 className="text-md font-semibold text-danger-strong">We couldn&apos;t load your invoices</h1>
      <p className="text-base text-ink-700">Something went wrong. Your invoices are safe.</p>
      <Button onClick={() => retry()}>Try again</Button>
    </div>
  );
}
