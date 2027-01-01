'use client';

import { useEffect, useState } from 'react';
import { cn } from '@/components/ui/cn';
import { apiFile } from '@/lib/documents';

// The picture needs the session to be read, so it is fetched once and kept while the app is open.
const kept = new Map<string, Promise<string>>();
const fetchPicture = (projectId: string, avatarId: string) => {
  let p = kept.get(avatarId);
  if (!p) {
    p = apiFile(`/projects/${projectId}/picture`).then((b) => URL.createObjectURL(b));
    p.catch(() => kept.delete(avatarId));
    kept.set(avatarId, p);
  }
  return p;
};
const SIZE = { sm: 'h-8 w-8 text-xs', md: 'h-10 w-10 text-base', lg: 'h-16 w-16 text-xl' };

/** Said beside a project's name when it has guests. */
export const GuestMark = () => <span className="rounded-full bg-success-subtle px-2 py-0.5 text-xs font-semibold text-success-strong">Guests</span>;

/** A project's picture, or the first letters of its name. */
export function ProjectPicture({ id, name, avatarId, src, size = 'sm', guests, className }: { id?: string; name: string; avatarId?: string | null; /** A picture just chosen, not saved yet. */ src?: string | null; size?: keyof typeof SIZE; /** Green: people from outside are in it (25990723). */ guests?: boolean; className?: string }) {
  const [got, setGot] = useState<{ id: string; url: string } | null>(null);
  useEffect(() => {
    if (!id || !avatarId) return;
    let gone = false;
    fetchPicture(id, avatarId).then((url) => { if (!gone) setGot({ id: avatarId, url }); }).catch(() => {});
    return () => { gone = true; };
  }, [id, avatarId]);
  const url = src ?? (avatarId && got?.id === avatarId ? got.url : null);
  const box = cn('inline-flex shrink-0 items-center justify-center rounded-md', SIZE[size], guests && 'ring ring-success', className);
  // eslint-disable-next-line @next/next/no-img-element -- a blob address, which next/image cannot load
  if (url) return <img src={url} alt="" className={cn(box, 'object-cover')} />;
  const letters = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => [...w][0]).join('').toUpperCase();
  return <span aria-hidden className={cn(box, 'font-semibold', guests ? 'bg-success-subtle text-success-strong' : 'bg-indigo-100 text-indigo-800')}>{letters || '#'}</span>;
}
