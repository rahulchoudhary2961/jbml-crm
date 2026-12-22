import { Skeleton } from '@/components/ui';

/** Loading state: the stage columns' shape in grey. */
export default function AutomationLoading() {
  return (
    <div role="status" aria-label="Loading automation" className="mx-auto flex max-w-design flex-col gap-4">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-4 w-96" />
      <div className="flex gap-3">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-64 w-56" />
        ))}
      </div>
    </div>
  );
}
