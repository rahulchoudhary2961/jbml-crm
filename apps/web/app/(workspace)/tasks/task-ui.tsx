'use client';

import type { ReactNode } from 'react';
import { Avatar, Button } from '@/components/ui';
import { AskAdmin } from '@/components/crm/AskAdmin';
import { cn } from '@/components/ui/cn';
import { ApiError, personById, type Person } from '@/lib/tasks';

/** Screen states from the PRD: no access, limit reached, error, first use, no results. */
export function StateBox({
  title,
  children,
  tone = 'default',
  action,
}: {
  title: string;
  children?: ReactNode;
  tone?: 'default' | 'danger';
  action?: ReactNode;
}) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn(
        'flex flex-col items-center gap-2 rounded-lg border px-6 py-10 text-center',
        tone === 'danger' ? 'border-danger-line bg-danger-faint' : 'border-line bg-surface',
      )}
    >
      <p className={cn('text-md font-semibold', tone === 'danger' && 'text-danger-strong')}>{title}</p>
      {children && <div className="max-w-md text-base text-ink-500">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/** Turns an API failure into the right PRD state (no access, limit reached or error). */
export function ErrorState({ error, onRetry, what }: { error: unknown; onRetry: () => void; what: string }) {
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 403) {
    return (
      <StateBox title="You don't have access">
        Ask <AskAdmin /> if you need to see {what}.
      </StateBox>
    );
  }
  if (status === 402 || status === 429) {
    return (
      <StateBox title="Limit reached">
        Your plan&apos;s limit has been reached. An admin can upgrade the plan in Settings → Billing.
      </StateBox>
    );
  }
  if (status === 404) {
    return <StateBox title="Not found">This may have been deleted, or you may not have access to it.</StateBox>;
  }
  return (
    <StateBox
      tone="danger"
      title={`We couldn't load the ${what}`}
      action={<Button onClick={onRetry}>Try again</Button>}
    >
      {error instanceof Error ? error.message : 'Something went wrong.'}
    </StateBox>
  );
}

/** A person's initials; a guest's are green (25990723). */
export function PersonAvatar({ person, size = 'sm' }: { person?: Person; size?: 'sm' | 'md' }) {
  return (
    <Avatar
      size={size}
      initials={person?.initials ?? '?'}
      tone={person?.role === 'guest' ? 'success' : person ? 'info' : 'neutral'}
      label={person ? `${person.name}${person.role === 'guest' ? ', guest' : ''}` : 'Unknown person'}
    />
  );
}

export { PeoplePicker } from '@/components/tasks/PeoplePicker';
export { NewTaskDialog } from '@/components/tasks/NewTaskDialog';
export { personById };
