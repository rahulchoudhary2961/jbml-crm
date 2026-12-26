import type { FormField, Target } from './form-fields.js';

/** Ready-made forms to start from (CRM-01). A template only fills in the settings of a new form; everything can be changed afterwards. */
type Template = {
  id: string;
  name: string;
  about: string;
  /** What it creates, in order of preference: a company without leads gets the first one it can use. */
  targets: Target[];
  settings: { title?: string; intro?: string; button_text?: string; thank_you?: string; after_action?: 'message' | 'reset'; duplicate_mode?: string };
  fields: (target: Target) => FormField[];
};

const f = (key: string, label: string, extra: Partial<FormField> = {}): FormField => ({ key, label, required: false, multiple: false, default: '', hint: '', show: null, ...extra });
const person = (t: Target) => (t === 'lead' ? 'lead' : 'contact');
/** The long answer, on the record the form makes. A form for the client alone, or for an item, has no such field. */
const words = (t: Target, label: string, extra: Partial<FormField> = {}): FormField[] =>
  t === 'lead' ? [f('lead.notes', label, extra)] : t === 'deal' ? [f('deal.description', label, extra)] : t === 'quote' ? [f('quote.notes', label, extra)] : [];
const name = (t: Target) => f(`${person(t)}.name`, 'Your name', { required: true, autocomplete: true });
const mobile = (t: Target, extra: Partial<FormField> = {}) => f(`${person(t)}.phones`, 'Mobile number', { hint: '98765 43210', autocomplete: true, ...extra });
const email = (t: Target, extra: Partial<FormField> = {}) => f(`${person(t)}.emails`, 'Email', { autocomplete: true, ...extra });
const company = (t: Target) => f(t === 'lead' ? 'lead.company_name' : 'company.name', 'Company', { autocomplete: true });

export const FORM_TEMPLATES: Template[] = [
  {
    id: 'contact', name: 'Contact us', about: 'A name, a number, an email and a message.', targets: ['lead', 'deal'],
    settings: { title: 'Get in touch', intro: 'Tell us what you need and we will get back to you.', thank_you: 'Thank you. We will reply within one working day.' },
    fields: (t) => [name(t), mobile(t), email(t), ...words(t, 'How can we help?')],
  },
  {
    id: 'callback', name: 'Call me back', about: 'Only a name and a number, for people who want a call.', targets: ['lead', 'deal'],
    settings: { title: 'We will call you', button_text: 'Ask for a call', thank_you: 'Thank you. We will call you soon.' },
    fields: (t) => [name(t), mobile(t, { required: true }), ...words(t, 'When is a good time to call?')],
  },
  {
    id: 'quote', name: 'Ask for a quote', about: 'Makes a quote with the client, their company and GSTIN.', targets: ['quote'],
    settings: { title: 'Ask for a quote', button_text: 'Ask for a quote', thank_you: 'Thank you. We will send your quote soon.', duplicate_mode: 'merge' },
    fields: (t) => [name(t), mobile(t), email(t, { required: true }), company(t), f('company.gstin', 'GSTIN', { hint: 'For the GST on your quote', hint_on_focus: true }), ...words(t, 'What do you need quoted?', { required: true })],
  },
  {
    id: 'feedback', name: 'Feedback', about: 'For clients you already have. Send it with a personal link, so it greets them by name.', targets: ['deal', 'lead'],
    settings: { title: 'How did we do, {{first_name}}?', intro: 'Your answer goes straight to the person who looked after you.', button_text: 'Send feedback', thank_you: 'Thank you for telling us.', duplicate_mode: 'open_deal' },
    fields: (t) => [name(t), mobile(t), email(t), ...words(t, 'What went well, and what could be better?', { required: true })],
  },
  {
    id: 'details', name: 'Client details', about: 'Adds or completes a contact and a company. No lead or deal is made.', targets: ['client'],
    settings: { title: 'Your details', intro: 'We use these for your bills and deliveries.', button_text: 'Save my details', thank_you: 'Thank you. Your details are saved.', duplicate_mode: 'merge' },
    fields: (t) => [name(t), mobile(t, { required: true }), email(t), company(t), f('company.gstin', 'GSTIN'), f('contact.billing_address', 'Billing address'), f('contact.shipping_address', 'Shipping address')],
  },
  {
    id: 'event', name: 'Event registration', about: 'Clears itself after each person, so one tablet at the door is enough.', targets: ['client'],
    settings: { title: 'Register', button_text: 'Register', thank_you: 'You are registered. See you there.', after_action: 'reset', duplicate_mode: 'merge' },
    // On a shared screen nothing may be remembered from the person before.
    fields: () => [f('contact.name', 'Your name', { required: true, autocomplete: false }), f('contact.phones', 'Mobile number', { required: true, hint: '98765 43210', autocomplete: false }), f('contact.emails', 'Email', { autocomplete: false }), f('company.name', 'Company', { autocomplete: false })],
  },
];
