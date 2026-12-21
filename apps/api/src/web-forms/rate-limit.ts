import { HttpException, HttpStatus } from '@nestjs/common';

// Simple per-address limit for the public form: 10 submissions a minute.
const hits = new Map<string, number[]>();
export function rateLimit(key: string, max = 10) {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= max) {
    throw new HttpException('Too many submissions. Please try again in a minute.', HttpStatus.TOO_MANY_REQUESTS);
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) hits.clear();
}
export const resetRateLimit = () => hits.clear();
