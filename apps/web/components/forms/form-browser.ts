// What a public web form keeps in, and asks of, the visitor's own browser (CRM-01): the last answers of fields with autocomplete on, and
// Google Analytics by its measurement ID.
import type { PublicField } from '@/lib/web-forms';

type Answers = Record<string, unknown>;
const place = (key: string) => `web-form:${key}`;
const KINDS = ['text', 'longtext', 'phones', 'emails', 'gstin', 'pan', 'url', 'list'];

/** The answers this browser gave last time, for the fields that ask for it. Nothing when storage is off. */
export function readSaved(key: string | undefined, fields: PublicField[]): Record<string, string | string[]> {
  if (!key || !fields.some((f) => f.autocomplete)) return {};
  try {
    const saved = JSON.parse(localStorage.getItem(place(key)) ?? '{}') as Record<string, unknown>;
    const out: Record<string, string | string[]> = {};
    for (const f of fields) {
      const v = saved?.[f.key];
      if (!f.autocomplete || !KINDS.includes(f.type)) continue;
      // A choice taken off the list since then is not offered again.
      if (f.type === 'list' && !f.options.some((o) => o.code === v)) continue;
      if (typeof v === 'string') out[f.key] = v;
      else if (Array.isArray(v) && v.every((x) => typeof x === 'string')) out[f.key] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveAnswers(key: string | undefined, fields: PublicField[], values: Answers) {
  const keep = fields.filter((f) => f.autocomplete && KINDS.includes(f.type) && values[f.key]).map((f) => [f.key, values[f.key]]);
  if (!key || !keep.length) return;
  try {
    localStorage.setItem(place(key), JSON.stringify(Object.fromEntries(keep)));
  } catch {
    // A browser that keeps nothing simply asks again next time.
  }
}

const TOKENS: Record<string, string> = {
  name: 'name', first_name: 'given-name', last_name: 'family-name', salutation: 'honorific-prefix', phones: 'tel', emails: 'email', title: 'organization-title',
  company_name: 'organization', address: 'street-address', billing_address: 'billing street-address', shipping_address: 'shipping street-address', city: 'address-level2', website: 'url', phone: 'tel',
};
/** The browser's own fill-in for a field: its kind of answer when on, "off" when off, or on a form several people fill in one after the other, and phones and emails when not set. */
export function browserHint(f: PublicField, remember: boolean): string | undefined {
  if (f.autocomplete === false) return 'off';
  if (f.autocomplete === undefined) return f.type === 'phones' ? 'tel' : f.type === 'emails' ? 'email' : undefined;
  if (!remember) return 'off';
  const [entity, ...code] = f.key.split('.');
  if (f.key === 'company.name') return 'organization';
  return ['lead', 'contact', 'company'].includes(entity) ? (TOKENS[code.join('.')] ?? 'on') : 'on';
}

type Gtag = (...args: unknown[]) => void;
type W = Window & { dataLayer?: unknown[]; gtag?: Gtag };
const ID = /^G-[A-Z0-9]{4,15}$/;

/** Loads Google Analytics once. Only a real measurement ID gets through, no answers are sent, and the page address goes without its tags. */
export function loadAnalytics(id: string) {
  const w = window as W;
  if (!ID.test(id) || document.getElementById(`ga-${id}`)) return;
  const layer = (w.dataLayer ??= []);
  // Google's script reads the arguments object itself, not an array.
  w.gtag ??= function () {
    // eslint-disable-next-line prefer-rest-params
    layer.push(arguments);
  };
  w.gtag('js', new Date());
  w.gtag('config', id, { page_location: window.location.origin + window.location.pathname, allow_google_signals: false, allow_ad_personalization_signals: false });
  const s = document.createElement('script');
  s.id = `ga-${id}`;
  s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;
  s.async = true;
  document.head.appendChild(s);
}

export function tellAnalytics(id: string) {
  (window as W).gtag?.('event', 'generate_lead', { send_to: id });
}
