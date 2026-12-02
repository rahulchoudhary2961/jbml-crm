'use client';

import { useEffect, useRef } from 'react';
import { Bell, Search, Sparkles } from 'lucide-react';
import { Avatar, Button, StatusChip } from '@/components/ui';

/** Top bar: search (Ctrl K), work-day timer, Ask AI, notifications, profile. 56px including its border. */
export function Topbar() {
  const searchRef = useRef<HTMLInputElement>(null);

  // Ctrl K (or Cmd K) focuses search from anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <header className="flex h-topbar shrink-0 items-center gap-3 border-b border-line bg-surface px-4">
      <div className="flex h-9 w-full max-w-96 items-center gap-2 rounded-md border border-line bg-surface-subtle px-3 focus-within:ring">
        <Search aria-hidden="true" size={16} className="shrink-0 text-ink-500" />
        <label htmlFor="global-search" className="sr-only">
          Search people, deals, tasks and files
        </label>
        <input
          ref={searchRef}
          id="global-search"
          type="search"
          placeholder="Search people, deals, tasks and files"
          className="min-w-0 flex-1 border-0 bg-transparent p-0 text-base outline-none placeholder:text-ink-placeholder"
        />
        <kbd className="hidden shrink-0 rounded-sm border border-line bg-surface px-1 text-xs text-ink-500 md:inline">
          Ctrl K
        </kbd>
      </div>

      <div className="ml-auto flex items-center gap-2">
        {/* Sample value: the real timer comes with clock-in (HR-03). */}
        <StatusChip tone="success" dot className="hidden md:inline-flex">
          Working · 3h 12m
        </StatusChip>
        <Button variant="secondary" leadingIcon={<Sparkles size={16} className="text-ai" />}>
          Ask AI
        </Button>
        <span className="relative inline-flex">
          <Button variant="secondary" aria-label="Notifications, 6 unread" leadingIcon={<Bell size={16} />} className="px-2" />
          <span
            aria-hidden="true"
            className="absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-2xs font-semibold text-white"
          >
            6
          </span>
        </span>
        <Avatar initials="PS" label="Priya Sharma, profile" />
      </div>
    </header>
  );
}
