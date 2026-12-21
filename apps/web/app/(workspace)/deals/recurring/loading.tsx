import { Skeleton } from '@/components/ui';

/** Loading state: the table's shape in grey. */
export default function RecurringLoading() {
  return (
    <div role="status" aria-label="Loading recurring deals" className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Skeleton className="h-7 w-56" />
        <Skeleton className="h-4 w-80" />
      </div>
      {Array.from({ length: 6 }, (_, i) => (
        <Skeleton key={i} className="h-12 w-full" />
      ))}
    </div>
  );
}
