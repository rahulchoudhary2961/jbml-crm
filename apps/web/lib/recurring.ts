import { currencyOf, type CurrencyList } from './currencies';
import { formatMoney, plural } from './format';

/** Recurring deals (CRM-37): what the API sends, and the words for a schedule. */
export interface RecurringDeal {
  id: string;
  name: string;
  description: string | null;
  pipeline_id: string;
  pipeline_name: string;
  stage_id: string | null;
  stage_name: string | null;
  /** The amount of every new deal, in the smallest unit of `currency`. */
  value: number | null;
  currency: string;
  /** True when the amount was set by hand; false while it is the products' total. */
  value_manual: boolean;
  products_count: number;
  products_total: number;
  /** Whether a new deal would get what the schedule's own deal has today; null when that deal is gone or cannot be seen. */
  same_as_deal: boolean | null;
  owner_id: string | null;
  source_deal_id: string | null;
  every: number;
  unit: 'days' | 'weeks' | 'months';
  start_date: string;
  end_kind: 'never' | 'after' | 'on';
  max_runs: number | null;
  end_date: string | null;
  status: 'active' | 'paused' | 'ended';
  last_error: string | null;
  runs_done: number;
  last_run: string | null;
  next_run: string | null;
}

const WORD = { days: ['day', 'days'], weeks: ['week', 'weeks'], months: ['month', 'months'] } as const;

/** "Every month", "Every 2 weeks". */
export function everyText(every: number, unit: RecurringDeal['unit']): string {
  return every === 1 ? `Every ${WORD[unit][0]}` : `Every ${every} ${WORD[unit][1]}`;
}

/** What every new deal gets, in words: "₹1,67,880 and 3 products". */
export function carriesText(currencies: CurrencyList | null, c: Pick<RecurringDeal, 'value' | 'currency' | 'products_count'>): string {
  const none = c.value === null || (c.value === 0 && !c.products_count);
  return `${none ? 'no amount' : formatMoney(c.value, currencyOf(currencies, c.currency))} and ${c.products_count ? plural(c.products_count, 'product') : 'no products'}`;
}

/** Today's date in India, as 2026-12-31. */
export function istToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

/** Tomorrow in India, as 2026-12-31. */
export function istTomorrow(): string {
  const [y, m, d] = istToday().split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}
