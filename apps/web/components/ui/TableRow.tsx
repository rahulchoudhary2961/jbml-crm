'use client';

import {
  forwardRef,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type TdHTMLAttributes,
  type ThHTMLAttributes,
} from 'react';
import { cn } from './cn';

/**
 * ❖ Table_Row — from the list tables (Tenants, Leads, Billing…):
 * header cells 12px medium muted on #F8F8F8, body cells 13px with a #F0F0F0 divider.
 * Figma pads cells 9–10px; snapped to 8px vertical / 12px horizontal.
 * Use inside a native <table> so screen readers get rows and columns for free.
 */
export type CellAlign = 'left' | 'center' | 'right';
export type SortDirection = 'ascending' | 'descending' | 'none';

export interface TableRowProps extends HTMLAttributes<HTMLTableRowElement> {
  /** Highlights the row and sets aria-selected (for tables with row selection). */
  selected?: boolean;
  /** Makes the whole row open something; it becomes keyboard focusable (Enter or Space). */
  onActivate?: () => void;
  /** Required with onActivate: what activating does, e.g. "Open Sharma Textiles". */
  activateLabel?: string;
  children: ReactNode;
}

export const TableRow = forwardRef<HTMLTableRowElement, TableRowProps>(function TableRow(
  { selected, onActivate, activateLabel, className, children, onKeyDown, ...rest },
  ref,
) {
  const interactive = Boolean(onActivate);
  const handleKey = (e: KeyboardEvent<HTMLTableRowElement>) => {
    onKeyDown?.(e);
    if (interactive && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      onActivate?.();
    }
  };
  return (
    <tr
      ref={ref}
      aria-selected={selected === undefined ? undefined : selected}
      tabIndex={interactive ? 0 : undefined}
      aria-label={interactive ? activateLabel : undefined}
      onClick={interactive ? onActivate : undefined}
      onKeyDown={handleKey}
      className={cn(
        'border-b border-line-subtle last:border-b-0',
        selected && 'bg-info-faint',
        interactive &&
          'cursor-pointer hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring focus-visible:ring-inset',
        className,
      )}
      {...rest}
    >
      {children}
    </tr>
  );
});

const alignClass: Record<CellAlign, string> = {
  left: 'text-left',
  center: 'text-center',
  right: 'text-right tabular-nums',
};

export interface TableCellProps extends Omit<TdHTMLAttributes<HTMLTableCellElement>, 'align'> {
  align?: CellAlign;
  /** Two-line cell: main text plus a muted line, as in "Sharma Textiles / sharmatextiles.[your-domain]". */
  secondary?: ReactNode;
}

export const TableCell = forwardRef<HTMLTableCellElement, TableCellProps>(function TableCell(
  { align = 'left', secondary, className, children, ...rest },
  ref,
) {
  return (
    <td ref={ref} className={cn('px-3 py-2 align-middle text-base text-ink', alignClass[align], className)} {...rest}>
      {secondary ? (
        <div className="flex flex-col">
          <span className="font-semibold">{children}</span>
          <span className="text-sm text-ink-500">{secondary}</span>
        </div>
      ) : (
        children
      )}
    </td>
  );
});

export interface TableHeaderCellProps extends Omit<ThHTMLAttributes<HTMLTableCellElement>, 'align'> {
  align?: CellAlign;
  /** Current sort of this column. Sets aria-sort. */
  sort?: SortDirection;
  /** Makes the header a sort button. */
  onSort?: () => void;
}

export const TableHeaderCell = forwardRef<HTMLTableCellElement, TableHeaderCellProps>(function TableHeaderCell(
  { align = 'left', sort, onSort, className, children, scope = 'col', ...rest },
  ref,
) {
  const arrow = sort === 'ascending' ? '↑' : sort === 'descending' ? '↓' : '';
  return (
    <th
      ref={ref}
      scope={scope}
      aria-sort={onSort ? sort ?? 'none' : undefined}
      className={cn(
        'whitespace-nowrap border-b border-line bg-surface-subtle px-3 py-2 text-sm font-medium text-ink-500',
        alignClass[align],
        className,
      )}
      {...rest}
    >
      {onSort ? (
        <button
          type="button"
          onClick={onSort}
          className="inline-flex items-center gap-1 rounded focus-visible:outline-none focus-visible:ring"
        >
          {children}
          <span aria-hidden="true">{arrow}</span>
        </button>
      ) : (
        children
      )}
    </th>
  );
});
