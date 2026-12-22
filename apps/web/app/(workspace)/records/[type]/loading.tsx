import { Skeleton } from '@/components/ui';

/** Loading state: the list's shape in grey, never a blank page. */
export default function RecordsLoading() {
  return (
    <div role="status" aria-label="Loading" className="mx-auto flex max-w-design flex-col gap-3">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-9 w-full" />
      {Array.from({ length: 6 }, (_, i) => (
        <Skeleton key={i} className="h-10 w-full" />
      ))}
    </div>
  );
}
