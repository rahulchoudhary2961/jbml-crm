// Web forms (CRM-01): shapes shared by the builder and the public page, the look palette, and the texts built into a form in two languages.

export type FormTarget = 'lead' | 'deal' | 'quote' | 'client' | 'item';
export type DuplicateMode = 'settings' | 'allow' | 'replace' | 'merge' | 'open_deal';
export type ShowOp = 'is' | 'is_not' | 'filled' | 'contains' | 'not_contains';
export type ShowCondition = { field: string; op: ShowOp; value?: string };
export type ShowRules = { action: 'show' | 'hide'; match: 'all' | 'any'; rules: ShowCondition[] };
/** Rules saved earlier are one condition that shows the field. */
export type ShowRule = ShowCondition | ShowRules;
export const rulesOf = (show: ShowRule): ShowRules => ('rules' in show ? show : { action: 'show', match: 'all', rules: [show] });
export type FormField = { key: string; label: string; required: boolean; multiple: boolean; default: string; hint: string; show: ShowRule | null; hint_on_focus?: boolean; autocomplete?: boolean };
export type Side = 'top' | 'right' | 'bottom' | 'left';
/** How the form looks, beyond its theme and colour. */
export type FormLook = { field_style: 'standard' | 'modern'; shadow: boolean; border_sides: Side[]; page_color: string | null };
export type FieldOption = { code: string; label: string };
/** A field as the public page gets it: the settings plus what kind of answer it takes. */
export type PublicField = FormField & { type: string; options: FieldOption[] };

export type WebForm = FormLook & {
  record_type_id: string | null;
  pipeline_id: string | null;
  use_active_deal: boolean;
  title: string | null;
  fail_message: string | null;
  redirect_delay: number;
  analytics_id: string | null;
  id: string;
  key: string;
  name: string;
  target: FormTarget;
  legacy: boolean;
  thank_you: string | null;
  is_active: boolean;
  submissions: number;
  /** The list only: viewers and submissions of the last 14 days, the trend against the 14 before, and who last opened or closed it. */
  views_14?: number;
  sent_14?: number;
  sent_before?: number;
  conversion?: number | null;
  trend?: 'up' | 'down' | 'same' | 'collecting';
  active_changed_at?: string | null;
  active_changed_by_name?: string | null;
  /** Which of our companies its quotes come from: null is the default seller, "main" the company profile (CRM-11). */
  seller: string | null;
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

export type PublicInfo = FormLook & {
  title: string | null;
  personal: boolean;
  prefill: Record<string, string>;
  fail_message: string | null;
  redirect_delay: number;
  analytics_id: string | null;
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
export type RequiredField = { key: string; label: string; can_ask: boolean };
export type Meta = {
  templates: { id: string; name: string; about: string; target: FormTarget }[];
  pipelines: { id: string; name: string }[];
  record_types: { id: string; name: string; link_contacts: boolean; link_companies: boolean; fields: CatalogField[]; required_custom: RequiredField[] }[];
  crm_mode: 'classic' | 'simple';
  targets: FormTarget[];
  entities_of: Record<FormTarget, string[]>;
  catalog: Record<string, CatalogField[]>;
  /** Custom fields staff must fill on every save, by kind of record; can_ask: whether a form may show the field to visitors. */
  required_custom?: Record<string, RequiredField[]>;
  people: { id: string; name: string; away_until: string | null }[];
  accents: string[];
  recaptcha_configured: boolean;
  max_forms: number;
};

export const TARGET_LABEL: Record<FormTarget, string> = { lead: 'A lead', deal: 'A deal with its client', quote: 'A quote with its client', client: 'Only the client (contact or company)', item: 'An item of a record type' };
export const ENTITY_LABEL: Record<string, string> = { lead: 'Lead', contact: 'Contact', company: 'Company', deal: 'Deal', quote: 'Quote', item: 'Item' };
export const OP_LABEL: Record<ShowOp, string> = { is: 'equals', is_not: 'does not equal', filled: 'is filled in', contains: 'contains', not_contains: 'does not contain' };
/** The tags a title and a subtitle can hold; a personal link fills them in. */
export const PERSONAL_TAGS = [
  { tag: '{{first_name}}', label: 'First name', sample: 'Asha' },
  { tag: '{{last_name}}', label: 'Surname', sample: 'Rao' },
  { tag: '{{company_name}}', label: 'Company name', sample: 'Rao Steel' },
];
export const withSamples = (s: string | null) => s && PERSONAL_TAGS.reduce((t, x) => t.replaceAll(x.tag, x.sample), s);
/** Ready-made looks: each only sets the options below it, which can then be changed one by one. */
export const LOOKS: { id: string; name: string; look: FormLook & { theme: 'light' | 'dark'; accent: string } }[] = [
  { id: 'business', name: 'Business', look: { theme: 'light', accent: 'slate', field_style: 'standard', shadow: false, border_sides: ['top'], page_color: null } },
  { id: 'modern', name: 'Modern', look: { theme: 'light', accent: 'purple', field_style: 'modern', shadow: true, border_sides: [], page_color: null } },
  { id: 'classic', name: 'Classic', look: { theme: 'light', accent: 'blue', field_style: 'standard', shadow: false, border_sides: ['top', 'right', 'bottom', 'left'], page_color: null } },
];
/** A field's rule keeps only conditions on fields still above it; a rule left with none is dropped. */
export function pruneRules(fields: FormField[]): FormField[] {
  return fields.map((x, i) => {
    if (!x.show) return x;
    const before = new Set(fields.slice(0, i).map((y) => y.key));
    const r = rulesOf(x.show);
    const rules = r.rules.filter((c) => before.has(c.field));
    return rules.length === r.rules.length ? x : { ...x, show: rules.length ? { ...r, rules } : null };
  });
}
export const DUPLICATE_LABEL: Record<DuplicateMode, string> = {
  settings: 'As the company’s repeat-sales setting says',
  allow: 'Allow: always make new records',
  replace: 'Replace: update the matching record with the new answers; phones and emails are added',
  merge: 'Merge: fill the empty fields of the matching record; phones and emails are added',
  open_deal: 'Add to the client’s open deal',
};

/** The look: a small fixed palette, in the design's own colours. A code like #1A56DB is also accepted. */
export const ACCENT_HEX: Record<string, string> = { blue: '#1D4ED8', green: '#16A34A', orange: '#EA580C', red: '#DC2626', purple: '#7E22CE', slate: '#404040' };
export const accentHex = (a: string) => (/^#[0-9A-Fa-f]{6}$/.test(a) ? a : (ACCENT_HEX[a] ?? ACCENT_HEX.blue));

/** CSS variables for the public page only; the rest of the app is untouched. */
export function lookVars(theme: 'light' | 'dark', accent: string, pageColor: string | null = null): Record<string, string> {
  const dark = theme === 'dark';
  return {
    '--f-page': pageColor && /^#[0-9A-Fa-f]{6}$/.test(pageColor) ? pageColor : dark ? '#0A0A0A' : '#F8F8F8',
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
    defaultThanks: (c: string) => `${c} has your message and will get back to you soon.`, add: 'Add another', choose: 'Choose…', failed: 'We could not send your answers. Please try again.', leaving: (n: number) => `Taking you to the next page in ${n} s.`, goNow: 'Go now',
  },
  hi: {
    send: 'भेजें', sending: 'भेजा जा रहा है…', required: 'यह जानकारी ज़रूरी है', thanks: 'धन्यवाद', sentAgain: 'भेज दिया गया। आप दूसरा भेज सकते हैं।', consent: 'सहमति',
    loading: 'लोड हो रहा है…', closedTitle: 'यह फ़ॉर्म बंद है', closed: 'अभी यह जवाब नहीं ले रहा। कृपया कंपनी से किसी और तरीके से संपर्क करें।',
    gone: 'यह फ़ॉर्म अब उपलब्ध नहीं है।', tooMany: 'बहुत ज़्यादा अनुरोध', tooManyText: 'कृपया एक मिनट रुककर फिर कोशिश करें।', retry: 'फिर कोशिश करें',
    optional: 'वैकल्पिक', robot: 'कृपया पुष्टि करें कि आप रोबोट नहीं हैं।', consentFirst: 'भेजने से पहले सहमति के लिए बॉक्स पर टिक करें।', powered: 'संचालित:',
    defaultThanks: (c: string) => `${c} को आपका संदेश मिल गया है और वे जल्द ही आपसे संपर्क करेंगे।`, add: 'एक और जोड़ें', choose: 'चुनें…', failed: 'आपके जवाब भेजे नहीं जा सके। कृपया फिर कोशिश करें।', leaving: (n: number) => `${n} सेकंड में अगला पेज खुलेगा।`, goNow: 'अभी जाएँ',
  },
} as const;

const asArray = (v: unknown): string[] => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]).map((x) => String(x));
const filled = (v: unknown) => asArray(v).some((x) => x.trim() !== '');

type Asked = { key: string; show: ShowRule | null; type?: string; options?: FieldOption[] };

function met(c: ShowCondition, dep: Asked | undefined, answer: unknown): boolean {
  const full = dep?.type === 'boolean' ? answer === true || answer === 'true' : filled(answer);
  if (c.op === 'filled') return full;
  const given = asArray(answer);
  const list = given.length ? given : [''];
  const wanted = c.value ?? '';
  if (c.op === 'is' || c.op === 'is_not') {
    const same = list.includes(wanted) || (dep?.type === 'boolean' && wanted === 'false' && !full);
    return c.op === 'is' ? same : !same;
  }
  const read = list.map((x) => (dep?.options?.find((o) => o.code === x)?.label ?? x).toLowerCase());
  const has = wanted !== '' && (read.some((x) => x.includes(wanted.toLowerCase())) || (!!dep?.options?.length && list.includes(wanted)));
  return c.op === 'contains' ? has : !has;
}

/** Which fields show for these answers: the same rule the server applies again on sending (form-fields.ts). */
export function visibleKeys(fields: Asked[], answers: Record<string, unknown>): Set<string> {
  const shown = new Set<string>();
  const byKey = new Map(fields.map((f) => [f.key, f]));
  for (const f of fields) {
    if (!f.show) { shown.add(f.key); continue; }
    const { action, match, rules } = rulesOf(f.show);
    const one = (c: ShowCondition) => met(c, byKey.get(c.field), shown.has(c.field) ? answers[c.field] : undefined);
    const ok = match === 'any' ? rules.some(one) : rules.every(one);
    if (ok === (action === 'show')) shown.add(f.key);
  }
  return shown;
}

export const embedLink = (origin: string, key: string) => `${origin}/f/${key}`;
export const iframeSnippet = (origin: string, key: string) =>
  `<iframe src="${embedLink(origin, key)}" title="Contact form" width="100%" height="640" style="border:0;max-width:520px"></iframe>`;
export const scriptSnippet = (origin: string, key: string) => `<script src="${origin}/forms-embed.js" data-form="${key}" async></script>`;
