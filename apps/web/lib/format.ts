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
  if (amount >= 10_000_000) return `₹${(amount / 10_000_000).toFixed(2)} Cr`;
  return `₹${(amount / 100_000).toFixed(1)} L`;
}
