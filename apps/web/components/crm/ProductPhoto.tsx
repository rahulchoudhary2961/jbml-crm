'use client';

import { useEffect, useState } from 'react';
import { Package } from 'lucide-react';
import { cn } from '@/components/ui/cn';
import { apiFile } from '@/lib/documents';

/** A product's photo (CRM-09), or an empty square for one without. `version` changes when the photo was replaced. */
export function ProductPhoto({ id, has, name, version = 0, className }: { id: string; has: boolean; name: string; version?: number; className?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!has) return;
    let url: string | null = null;
    let stop = false;
    apiFile(`/products/${id}/photo`)
      .then((b) => {
        if (stop) return;
        url = URL.createObjectURL(b);
        setSrc(url);
      })
      .catch(() => {});
    return () => {
      stop = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, has, version]);
  return (
    <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-line bg-surface-subtle', className)}>
      {has && src ? (
        // The picture comes from the API with the session's headers, which next/image cannot send.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={`Photo of ${name}`} className="h-full w-full object-cover" />
      ) : (
        <Package size={16} aria-hidden className="text-ink-400" />
      )}
    </span>
  );
}
