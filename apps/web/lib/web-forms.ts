// Web forms (CRM-01): shapes shared by the builder and the public page, the look palette, and the texts built into a form in two languages.

export type FormTarget = 'lead' | 'deal' | 'quote';
export type DuplicateMode = 'settings' | 'allow' | 'replace' | 'merge' | 'open_deal';
export type ShowRule = { field: string; op: 'is' | 'is_not' | 'filled'; value?: string };
export type FormField = { key: string; label: string; required: boolean; multiple: boolean; default: string; hint: string; show: ShowRule | null };
export type FieldOption = { code: string; label: string };
/** A field as the public page gets it: the settings plus what kind of answer it takes. */
export type PublicField = FormField & { type: string; options: FieldOption[] };

export type WebForm = {
  id: string;
  key: string;
  name: string;
  target: FormTarget;
  legacy: boolean;
  thank_you: string | null;
  is_active: boolean;
  submissions: number;
  duplicate_mode: DuplicateMode;
  fields: FormField[];
  consent_required: boolean;
  consent_text: string | null;
  consent_version: number;
  hidden_names: string[];
  queue: string[];
  after_action: 'message' | 'redirect' | 'reset';
  redirect_url: string | null;
  recaptcha_site_key: string | null;
  language: 'en' | 'hi';
  show_powered_by: boolean;
  theme: 'light' | 'dark';
  accent: string;
  intro: string | null;
  button_text: string | null;
  created_at: string;
};

export type PublicInfo = {
  company: string;
  form_name: string;
  intro: string | null;
  thank_you: string | null;
  button_text: string | null;
  language: 'en' | 'hi';
  theme: 'light' | 'dark';
  accent: string;
  show_powered_by: boolean;
  after_action: 'message' | 'redirect' | 'reset';
  redirect_url: string | null;
  hidden_names: string[];
  recaptcha_site_key: string | null;
  consent: { text: string; hash: string } | null;
  fields: PublicField[];
};

export type CatalogField = { key: string; label: string; type: string; options: FieldOption[]; custom: boolean };
export type Meta = {
  crm_mode: 'classic' | 'simple';
  targets: FormTarget[];
  entities_of: Record<FormTarget, string[]>;
  catalog: Record<string, CatalogField[]>;
  /** Custom fields staff must fill on every save, by kind of record; can_ask: whether a form may show the field to visitors. */
  required_custom?: Record<string, { key: string; label: string; can_ask: boolean }[]>;
  people: { id: string; name: string; away_until: string | null }[];
  accents: string[];
  recaptcha_configured: boolean;
  max_forms: number;
};

export const TARGET_LABEL: Record<FormTarget, string> = { lead: 'A lead', deal: 'A deal with its client', quote: 'A quote with its client' };
export const ENTITY_LABEL: Record<string, string> = { lead: 'Lead', contact: 'Contact', company: 'Company', deal: 'Deal', quote: 'Quote' };
export const DUPLICATE_LABEL: Record<DuplicateMode, string> = {
  settings: 'As the company’s repeat-sales setting says',
  allow: 'Allow: always make new records',
  replace: 'Replace: update the matching record with the new answers',
  merge: 'Merge: fill only the empty fields of the matching record',
  open_deal: 'Add to the client’s open deal',
};

/** The look: a small fixed palette, in the design's own colours. A code like #1A56DB is also accepted. */
export const ACCENT_HEX: Record<string, string> = { blue: '#1D4ED8', green: '#16A34A', orange: '#EA580C', red: '#DC2626', purple: '#7E22CE', slate: '#404040' };
export const accentHex = (a: string) => (/^#[0-9A-Fa-f]{6}$/.test(a) ? a : (ACCENT_HEX[a] ?? ACCENT_HEX.blue));

/** CSS variables for the public page only; the rest of the app is untouched. */
export function lookVars(theme: 'light' | 'dark', accent: string): Record<string, string> {
  const dark = theme === 'dark';
  return {
    '--f-page': dark ? '#0A0A0A' : '#F8F8F8',
    '--f-card': dark ? '#171717' : '#FFFFFF',
    '--f-text': dark ? '#F8F8F8' : '#171717',
    '--f-muted': dark ? '#A3A3A3' : '#6B6B6B',
    '--f-line': dark ? '#404040' : '#E5E5E5',
    '--f-input': dark ? '#262626' : '#FFFFFF',
    '--f-acc': accentHex(accent),
    '--f-danger': dark ? '#FCA5A5' : '#991B1B',
  };
}

/** The texts built into a form. Everything an admin writes (labels, hints, consent, thank-you) is shown as written. */
export const TEXTS = {
  en: {
    send: 'Send', sending: 'Sending…', required: 'This is required', thanks: 'Thank you', sentAgain: 'Sent. You can send another.', consent: 'Consent',
    loading: 'Loading…', closedTitle: 'This form is closed', closed: 'It is not taking answers now. Please contact the company another way.',
    gone: 'This form is not available any more.', tooMany: 'Too many requests', tooManyText: 'Please wait a minute and try again.', retry: 'Try again',
    optional: 'optional', robot: 'Please confirm you are not a robot.', consentFirst: 'Please tick the box to agree before sending.', powered: 'Powered by',
    defaultThanks: (c: string) => `${c} has your message and will get back to you soon.`, add: 'Add another', choose: 'Choose…',
  },
  hi: {
    send: 'भेजें', sending: 'भेजा जा रहा है…', required: 'यह जानकारी ज़रूरी है', thanks: 'धन्यवाद', sentAgain: 'भेज दिया गया। आप दूसरा भेज सकते हैं।', consent: 'सहमति',
    loading: 'लोड हो रहा है…', closedTitle: 'यह फ़ॉर्म बंद है', closed: 'अभी यह जवाब नहीं ले रहा। कृपया कंपनी से किसी और तरीके से संपर्क करें।',
    gone: 'यह फ़ॉर्म अब उपलब्ध नहीं है।', tooMany: 'बहुत ज़्यादा अनुरोध', tooManyText: 'कृपया एक मिनट रुककर फिर कोशिश करें।', retry: 'फिर कोशिश करें',
    optional: 'वैकल्पिक', robot: 'कृपया पुष्टि करें कि आप रोबोट नहीं हैं।', consentFirst: 'भेजने से पहले सहमति के लिए बॉक्स पर टिक करें।', powered: 'संचालित:',
    defaultThanks: (c: string) => `${c} को आपका संदेश मिल गया है और वे जल्द ही आपसे संपर्क करेंगे।`, add: 'एक और जोड़ें', choose: 'चुनें…',
  },
} as const;

const asArray = (v: unknown): string[] => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]).map((x) => String(x));
const filled = (v: unknown) => asArray(v).some((x) => x.trim() !== '');

/** Which fields show for these answers: the same rule the server applies again on sending. */
export function visibleKeys(fields: { key: string; show: ShowRule | null }[], answers: Record<string, unknown>): Set<string> {
  const shown = new Set<string>();
  for (const f of fields) {
    if (!f.show) { shown.add(f.key); continue; }
    const dep = shown.has(f.show.field) ? answers[f.show.field] : undefined;
    const list = asArray(dep);
    const ok = f.show.op === 'filled' ? filled(dep) : f.show.op === 'is' ? list.includes(f.show.value ?? '') : !list.includes(f.show.value ?? '');
    if (ok) shown.add(f.key);
  }
  return shown;
}

export const embedLink = (origin: string, key: string) => `${origin}/f/${key}`;
export const iframeSnippet = (origin: string, key: string) =>
  `<iframe src="${embedLink(origin, key)}" title="Contact form" width="100%" height="640" style="border:0;max-width:520px"></iframe>`;
export const scriptSnippet = (origin: string, key: string) => `<script src="${origin}/forms-embed.js" data-form="${key}" async></script>`;
