'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Suspense } from 'react';
import { useMe } from '@/lib/session';
import { useLive } from '@/lib/live';
import { useCrmMode } from '@/lib/crm-mode';
import { cn } from '@/components/ui/cn';
import { ICONS, useRecordTypes } from '@/lib/record-types';
import { guestMay, navGroups, type NavGroup, type NavItem } from './nav';

/**
 * Left sidebar from the Figma screens: 232px, #F8F8F8, current page #E8E8E8.
 * PRD: below 1024px it shrinks to icons. Labels stay available to screen readers.
 */
export function Sidebar() {
  const me = useMe();
  const seats = me?.seats;
  const pct = seats ? Math.min(100, Math.round(((seats.used + seats.pending) / seats.seat_limit) * 100)) : 0;
  return (
    <aside className="sticky top-0 flex h-screen w-14 shrink-0 flex-col border-r border-line bg-surface-subtle lg:w-sidebar">
      <div className="flex h-14 shrink-0 items-center gap-2 px-2 lg:px-3">
        <span
          aria-hidden="true"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-ink text-sm font-bold text-white"
        >
          YB
        </span>
        <div className="hidden min-w-0 lg:block">
          <p className="truncate text-base font-semibold leading-4">[Your Brand]</p>
          <p className="truncate text-xs text-ink-500">{me ? `${me.company.name} workspace` : ' '}</p>
        </div>
      </div>

      {/* The current path is only known per request, so the highlighted nav streams in.
          The fallback is the same nav without a highlight, so every link is in the static shell. */}
      <Suspense fallback={<NavList pathname={null} />}>
        {me?.role === 'guest' ? <GuestNavList /> : <ActiveNavList />}
      </Suspense>

      {seats && (
        <div className="hidden shrink-0 p-2 lg:block">
          <div className="rounded-lg border border-line bg-surface p-3">
            <p className="text-base font-medium">
              {seats.used} of {seats.seat_limit} seats used
            </p>
            {seats.pending > 0 && <p className="text-xs text-ink-500">{seats.pending} invite{seats.pending === 1 ? '' : 's'} waiting</p>}
            <div
              role="progressbar"
              aria-label="Seats used"
              aria-valuemin={0}
              aria-valuemax={seats.seat_limit}
              aria-valuenow={seats.used + seats.pending}
              className="mt-2 h-1 overflow-hidden rounded-full bg-surface-track"
            >
              <div className="h-full rounded-full bg-ink" style={{ width: `${pct}%` }} />
            </div>
            <Link href="/settings/team" className="mt-2 inline-block text-base text-primary hover:underline">
              {me?.role === 'member' ? 'See the team' : 'Invite people'}
            </Link>
          </div>
        </div>
      )}
    </aside>
  );
}

/** What a guest may open. The company's own lists are not asked for. */
function GuestNavList() {
  const pathname = usePathname();
  const live = useLive();
  return <NavList pathname={pathname} badges={{ '/messenger': live.unreadChats, '/tasks': live.unreadTasks }} only={guestMay} />;
}

function ActiveNavList() {
  const pathname = usePathname();
  const live = useLive();
  // Without leads (CRM-38) the Leads page is not offered; the leads stay stored and return when the company switches back.
  const mode = useCrmMode();
  // The company's own record types (CRM-47) the person may read, as a group after CRM.
  const types = useRecordTypes();
  const extra: NavGroup[] = types?.length ? [{ title: 'Record types', items: types.map((t) => ({ label: t.name, href: `/records/${t.id}`, icon: ICONS[t.icon] ?? ICONS.file, built: true })) }] : [];
  // Real counts only: unread chats on Messenger, news in the person's tasks on My tasks.
  return <NavList pathname={pathname} badges={{ '/messenger': live.unreadChats, '/tasks': live.unreadTasks }} hidden={mode === 'simple' ? ['/leads'] : []} extra={extra} />;
}

function NavList({ pathname, badges = {}, hidden = [], extra = [], only }: { pathname: string | null; badges?: Record<string, number>; hidden?: string[]; extra?: NavGroup[]; only?: (href: string) => boolean }) {
  // /tasks/flows is under /tasks too: only the closest item is the current one.
  const current = [...navGroups, ...extra].flatMap((g) => g.items).filter((i) => pathname && (pathname === i.href || pathname.startsWith(`${i.href}/`))).sort((a, b) => b.href.length - a.href.length)[0]?.href;
  return (
    <nav aria-label="Main" className="min-h-0 flex-1 overflow-y-auto px-1 pb-2 lg:px-2">
      {navGroups.flatMap((g) => (g.title === 'CRM' ? [g, ...extra] : [g])).filter((g) => !only || g.items.some((i) => only(i.href))).map((group) => (
        <div key={group.title} className="mt-2">
          <h2 className="hidden px-2 pb-1 pt-2 text-xs font-medium uppercase tracking-wide text-ink-500 lg:block">
            {group.title}
          </h2>
          <ul className="flex flex-col">
            {group.items.filter((item) => !hidden.includes(item.href) && (!only || only(item.href))).map((item) => (
              <li key={item.href}>
                <NavRow item={badges[item.href] ? { ...item, badge: badges[item.href] } : item} active={item.href === current} />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function NavRow({ item, active }: { item: NavItem; active: boolean }) {
  const Icon = item.icon;
  const base = 'flex h-7 w-full items-center gap-2 rounded px-2 text-base text-ink-800';
  const content = (
    <>
      <Icon aria-hidden="true" size={16} strokeWidth={1.75} className="shrink-0" />
      <span className="sr-only min-w-0 flex-1 truncate lg:not-sr-only">{item.label}</span>
      {item.badge !== undefined && (
        <span className="hidden rounded-full bg-surface-active px-2 text-2xs font-medium leading-4 text-ink-700 lg:inline">
          {item.badge}
        </span>
      )}
    </>
  );

  if (!item.built) {
    // The page is not built yet, so this is not a link.
    return (
      <span aria-disabled="true" title={`${item.label} is not built yet`} className={cn(base, 'cursor-default')}>
        {content}
      </span>
    );
  }

  return (
    <Link
      href={item.href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        base,
        'focus-visible:outline-none focus-visible:ring',
        active ? 'bg-surface-active font-semibold' : 'hover:bg-surface-active',
      )}
    >
      {content}
    </Link>
  );
}
