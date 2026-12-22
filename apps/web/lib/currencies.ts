'use client';

import { useEffect, useState } from 'react';
import { api } from './api';
import { formatMoney, INR, type MoneyCurrency } from './format';

/** One of the company's currencies (CRM-42), with today's rate to ₹ (null for INR). */
export interface Currency extends MoneyCurrency {
  name: string;
  is_active: boolean;
  is_base: boolean;
  rate: string | null;
  rate_date: string | null;
  rates: number;
  in_use: boolean;
  position: number;
}
export interface CurrencyList {
  currencies: Currency[];
  known: { code: string; name: string; symbol: string; decimals: number }[];
  max: number;
  today: string;
}

// One request shared by every component on the page; refreshCurrencies() reloads it after the settings change.
let current: CurrencyList | null = null;
let inflight: Promise<CurrencyList> | null = null;
const listeners = new Set<(c: CurrencyList) => void>();

function load(): Promise<CurrencyList> {
  inflight ??= api<CurrencyList>('/currencies')
    .then((c) => {
      current = c;
      listeners.forEach((l) => l(c));
      return c;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}
export function refreshCurrencies() {
  return load();
}
export function setCurrencies(c: CurrencyList) {
  current = c;
  listeners.forEach((l) => l(c));
}

/** The company's currencies, INR first; null while loading. */
export function useCurrencies(): CurrencyList | null {
  const [c, setC] = useState<CurrencyList | null>(current);
  useEffect(() => {
    listeners.add(setC);
    if (!current) void load().catch(() => {});
    return () => {
      listeners.delete(setC);
    };
  }, []);
  return c;
}

/** The currency of a code, from the list, or a plain one (the code as its symbol) while the list loads. */
export function currencyOf(list: CurrencyList | null, code: string | null | undefined): MoneyCurrency {
  if (!code || code === 'INR') return INR;
  return list?.currencies.find((c) => c.code === code) ?? { code, symbol: code, decimals: 2 };
}

/** An amount in its currency; for another currency with a known ₹ value, "≈ ₹…" after it. */
export function money(list: CurrencyList | null, minor: number | null | undefined, code: string | null | undefined, inr?: number | null): string {
  const cur = currencyOf(list, code);
  const main = formatMoney(minor, cur);
  if (cur.code === 'INR' || inr === undefined || inr === null) return main;
  return `${main} (≈ ${formatMoney(inr)})`;
}

/** The list, loading it first if no screen has yet. */
export function ensureCurrencies(): Promise<CurrencyList> {
  return current ? Promise.resolve(current) : load();
}

/** "1,250.50" in a currency -> its minor units; null when blank or invalid. */
export function parseAmount(input: string, decimals: number): number | null {
  const cleaned = input.replace(/[^\d.]/g, '');
  if (!cleaned || cleaned.split('.').length > 2) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 10 ** decimals) : null;
}

/** Minor units -> the plain number a person types ("1250.5"), for an amount field. */
export function amountText(minor: number | null | undefined, decimals: number): string {
  return minor ? String(minor / 10 ** decimals) : '';
}
