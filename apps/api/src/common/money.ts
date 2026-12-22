/** A currency as amounts are shown in it (CRM-42). */
export type MoneyCurrency = { code: string; symbol: string; decimals: number };
export const INR: MoneyCurrency = { code: 'INR', symbol: '₹', decimals: 2 };

/**
 * An amount in a currency's minor units, as people read it: ₹1,67,880 (Indian lakh and crore grouping) for rupees, $1,250.50 or
 * AED 1,250 (international grouping) for others. The fraction shows only when there is one, with the currency's own decimals.
 * The web app has the same rule in apps/web/lib/format.ts.
 */
export function formatMoney(minor: number | null | undefined, cur: MoneyCurrency = INR): string {
  const n = Number(minor ?? 0);
  const d = cur.decimals;
  const whole = n / 10 ** d;
  const hasFraction = d > 0 && n % 10 ** d !== 0;
  const digits = new Intl.NumberFormat(cur.code === 'INR' ? 'en-IN' : 'en-US', {
    minimumFractionDigits: hasFraction ? d : 0,
    maximumFractionDigits: hasFraction ? d : 0,
  }).format(Math.abs(whole));
  // A symbol made of letters (AED, CHF) is followed by a space; ₹, $, € are not.
  const sym = /^[A-Za-z]+$/.test(cur.symbol) ? `${cur.symbol} ` : cur.symbol;
  return `${n < 0 ? '-' : ''}${sym}${digits}`;
}
