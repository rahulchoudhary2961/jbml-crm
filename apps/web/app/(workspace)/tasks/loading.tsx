import { Skeleton } from '@/components/ui';

/** Loading state: task list skeleton. */
export default function TasksLoading() {
  return (
    <div role="status" aria-label="Loading tasks" className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-72" />
      </div>
      <div className="flex gap-2">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-6 w-20" />
        ))}
      </div>
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-8 w-96" />
      <div className="space-y-2">
        {Array.from({ length: 10 }, (_, i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    </div>
  );
}
