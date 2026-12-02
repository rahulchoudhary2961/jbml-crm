import { forwardRef, useId, type HTMLAttributes, type ReactNode } from 'react';
import { cn } from './cn';

/**
 * ❖ KPI_Tile — from the `.kpi` styles: 12px muted label, 22px semibold value, 12px delta line.
 */
export type KpiTrend = 'up' | 'down' | 'flat';
/** Whether the trend is good news. "down" churn is good, "down" revenue is bad. */
export type KpiSentiment = 'positive' | 'negative' | 'neutral';

export interface KpiTileProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  label: string;
  /** Already formatted, e.g. "₹38.6 L" or "1,042". */
  value: ReactNode;
  /** Short note under the value, e.g. "6.3% vs November". */
  delta?: string;
  trend?: KpiTrend;
  sentiment?: KpiSentiment;
  /** Optional small control in the corner, e.g. a period menu. */
  action?: ReactNode;
}

const sentimentClass: Record<KpiSentiment, string> = {
  positive: 'text-success-delta',
  negative: 'text-danger-text',
  neutral: 'text-ink-500',
};

const trendWord: Record<KpiTrend, string> = { up: 'Up', down: 'Down', flat: 'No change' };
const trendArrow: Record<KpiTrend, string> = { up: '▲', down: '▼', flat: '' };

export const KpiTile = forwardRef<HTMLDivElement, KpiTileProps>(function KpiTile(
  { label, value, delta, trend = 'flat', sentiment = 'neutral', action, className, ...rest },
  ref,
) {
  const labelId = useId();
  return (
    <div
      ref={ref}
      role="group"
      aria-labelledby={labelId}
      className={cn('flex min-w-0 flex-1 flex-col rounded-lg border border-line bg-surface p-4', className)}
      {...rest}
    >
      <div className="flex items-start justify-between gap-2">
        <span id={labelId} className="text-sm text-ink-500">
          {label}
        </span>
        {action}
      </div>
      <span className="text-4xl font-semibold leading-8 text-ink">{value}</span>
      {delta && (
        <span className={cn('text-sm font-medium', sentimentClass[sentiment])}>
          {trendArrow[trend] && <span aria-hidden="true">{trendArrow[trend]} </span>}
          <span className="sr-only">{trendWord[trend]}: </span>
          {delta}
        </span>
      )}
    </div>
  );
});
