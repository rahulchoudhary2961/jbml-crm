/** Indian rupee format with lakh/crore grouping: 1510000 -> "₹15,10,000". */
export function formatINR(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}

/** Indian digit grouping without a symbol: 1284 -> "1,284", 1042000 -> "10,42,000". */
export function formatNumber(n: number): string {
  return new Intl.NumberFormat('en-IN').format(n);
}

/** Short rupee amounts for totals: 1840000 -> "₹18.4 L", 124000000 -> "₹12.40 Cr". */
export function formatCompactINR(amount: number): string {
  // Below a lakh the short form hides the amount (₹53,100 would read "₹0.5 L"), so it is written out.
  if (Math.abs(amount) < 100_000) return formatINR(amount);
  if (amount >= 10_000_000) return `₹${(amount / 10_000_000).toFixed(2)} Cr`;
  return `₹${(amount / 100_000).toFixed(1)} L`;
}

/** A currency as amounts are shown in it (CRM-42). */
export interface MoneyCurrency {
  code: string;
  symbol: string;
  decimals: number;
}
export const INR: MoneyCurrency = { code: 'INR', symbol: '₹', decimals: 2 };

/**
 * An amount in a currency's minor units, as people read it: ₹1,67,880 (lakh and crore grouping) for rupees, $1,250.50 or AED 1,250
 * (international grouping) for others. The fraction shows only when there is one. Same rule as the API's common/money.ts.
 */
export function formatMoney(minor: number | null | undefined, cur: MoneyCurrency = INR): string {
  const n = Number(minor ?? 0);
  const d = cur.decimals;
  const hasFraction = d > 0 && n % 10 ** d !== 0;
  const digits = new Intl.NumberFormat(cur.code === 'INR' ? 'en-IN' : 'en-US', {
    minimumFractionDigits: hasFraction ? d : 0,
    maximumFractionDigits: hasFraction ? d : 0,
  }).format(Math.abs(n / 10 ** d));
  const sym = /^[A-Za-z]+$/.test(cur.symbol) ? `${cur.symbol} ` : cur.symbol;
  return `${n < 0 ? '-' : ''}${sym}${digits}`;
}

/** An Indian mobile number as people read it: "9811100055" or "+919811100055" -> "+91 98111 00055". Others are shown as typed. */
export function formatPhone(phone: string): string {
  const m = /^(?:\+91|91|0)?([6-9]\d{4})(\d{5})$/.exec(phone.replace(/[\s-]/g, ''));
  return m ? `+91 ${m[1]} ${m[2]}` : phone;
}

/** "1 invoice", "3 invoices". */
export function plural(n: number, word: string): string {
  return `${formatNumber(n)} ${word}${n === 1 ? '' : 's'}`;
}
