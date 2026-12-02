import { Skeleton } from '@/components/ui';

/** Loading state: the board's shape in grey, never a blank page. */
export default function DealsLoading() {
  return (
    <div role="status" aria-label="Loading deals" className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-80" />
      </div>
      <Skeleton className="h-8 w-72" />
      <div className="grid grid-cols-[repeat(5,minmax(220px,1fr))] gap-3 overflow-hidden">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="flex flex-col gap-2 rounded-lg bg-surface-subtle p-2">
            <Skeleton className="h-10 w-full" />
            {Array.from({ length: 3 }, (_, j) => (
              <Skeleton key={j} className="h-24 w-full" />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
