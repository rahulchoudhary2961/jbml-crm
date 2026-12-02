import { Skeleton } from '@/components/ui';

/** Loading state: grey shapes in the page layout, never a blank page. */
export default function LeadsLoading() {
  return (
    <div role="status" aria-label="Loading leads" className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex items-start justify-between">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-7 w-24" />
          <Skeleton className="h-4 w-64" />
        </div>
        <Skeleton className="h-9 w-72" />
      </div>
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-20 w-full" />
      <div className="flex flex-col gap-2 rounded-lg border border-line p-3">
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    </div>
  );
}
