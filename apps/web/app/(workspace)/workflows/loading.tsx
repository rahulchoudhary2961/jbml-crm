import { Skeleton } from '@/components/ui';

/** Loading state: the list's shape in grey. */
export default function WorkflowsLoading() {
  return (
    <div role="status" aria-label="Loading workflows" className="mx-auto flex max-w-design flex-col gap-4">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-9 w-80" />
      <div className="flex flex-col gap-2">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    </div>
  );
}
