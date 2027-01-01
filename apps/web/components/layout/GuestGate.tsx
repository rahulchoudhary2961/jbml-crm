'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { useGuest } from '@/lib/session';
import { guestMay } from './nav';

/** A guest who opens a page of the company gets told so instead of an error (COL-10). The server refuses it in any case. */
export function GuestGate({ children }: { children: ReactNode }) {
  // The address is only read for a guest: nobody is signed in when a page is prerendered, and its address is not known then.
  return useGuest() ? <Gate>{children}</Gate> : children;
}

function Gate({ children }: { children: ReactNode }) {
  if (guestMay(usePathname())) return children;
  return (
    <div role="status" className="mx-auto flex max-w-design flex-col items-center gap-2 rounded-lg border border-line bg-surface px-6 py-10 text-center">
      <p className="text-md font-semibold">You don&apos;t have access</p>
      <p className="max-w-md text-base text-ink-500">You are a guest here: only the projects you were invited to are open to you.</p>
      <Link href="/projects" className="mt-2 text-base text-primary hover:underline">Go to my projects</Link>
    </div>
  );
}
