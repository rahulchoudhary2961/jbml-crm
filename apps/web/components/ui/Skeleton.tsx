import { type HTMLAttributes } from 'react';
import { cn } from './cn';

/** ❖ Skeleton — grey placeholder shape for the Loading state. Size it with classes, e.g. `h-4 w-32`. */
export function Skeleton({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div aria-hidden="true" className={cn('animate-pulse rounded-md bg-surface-track', className)} {...rest} />;
}
