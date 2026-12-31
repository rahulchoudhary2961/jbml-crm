'use client';

import { useMemo, useState } from 'react';
import { Button, Labeled, fieldClass, confirmAction } from '@/components/ui';
import { SellerSetting } from '@/components/crm/SellerSelect';
import { WebFormView } from '@/components/forms/WebFormView';
import { api } from '@/lib/api';
import { useOnce } from '@/lib/use-once';
import { HeaderOptions, LookOptions } from './look-options';
import { ShowRulesEditor } from './show-rules';
import {
  ACCENT_HEX, DUPLICATE_LABEL, ENTITY_LABEL, TARGET_LABEL, pruneRules, withSamples,
  type CatalogField, type DuplicateMode, type FormField, type FormTarget, type Meta, type PublicInfo, type WebForm,
} from '@/lib/web-forms';

const box = 'flex flex-col gap-3 rounded-lg border border-line bg-surface p-4';
/** Kinds of answers a browser can remember. */
const REMEMBERED = ['text', 'address', 'longtext', 'phones', 'emails', 'gstin', 'pan', 'url', 'list'];
const NOTHING: Record<string, string> = {};
const small = 'h-8 rounded-md border border-line bg-surface px-2 text-sm focus-visible:outline-none focus-visible:ring';

/** The form builder (CRM-01): what it creates, its fields, consent, duplicates, owners, what happens after sending, and the look, with a live preview. */
export function FormEditor({ initial, meta, company, onClose, onSaved }: { initial: WebForm; meta: Meta; company: string; onClose: () => void; onSaved: (f: WebForm) => void }) {
  const [f, setF] = useState<WebForm>(initial);
  const [people, setPeople] = useState(meta.people);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [saving, once] = useOnce();
  const [hex, setHex] = useState(initial.accent.startsWith('#') ? initial.accent : '');
  const [hiddenText, setHiddenText] = useState(initial.hidden_names.join(', '));
  const patch = (p: Partial<WebForm>) => { setF((x) => ({ ...x, ...p })); setDirty(true); setSaved(''); };

  // An item form has the fields of its own record type, and asks for a client only when that type can be linked to one.
  const type = f.target === 'item' ? meta.record_types.find((t) => t.id === f.record_type_id) : undefined;
  const entities = meta.entities_of[f.target].filter((e) => f.target !== 'item' || e === 'item' || (e === 'contact' ? type?.link_contacts : type?.link_companies));
  const catalog = useMemo(() => ({ ...meta.catalog, item: [...(meta.catalog.item ?? []), ...(type?.fields ?? [])] }) as Record<string, CatalogField[]>, [meta, type]);
  const byKey = useMemo(() => new Map(Object.values(catalog).flat().map((c) => [c.key, c])), [catalog]);
  const addable: { entity: string; fields: CatalogField[] }[] = entities.map((e) => ({ entity: e, fields: (catalog[e] ?? []).filter((c) => !f.fields.some((x) => x.key === c.key)) })).filter((g) => g.fields.length);

  const setField = (i: number, p: Partial<FormField>) => patch({ fields: f.fields.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= f.fields.length) return;
    const next = [...f.fields];
    [next[i], next[j]] = [next[j], next[i]];
    // A rule can only look at a field above it: a condition that now looks below is dropped.
    patch({ fields: pruneRules(next) });
  };
  const remove = (i: number) => patch({ fields: pruneRules(f.fields.filter((_, j) => j !== i)) });
  /** Custom fields staff must fill on every save that this form does not ask for (CRM-01, ADM-13). */
  const unasked = entities.flatMap((e) => ((e === 'item' ? type?.required_custom : meta.required_custom?.[e]) ?? []).filter((r) => !f.fields.some((x) => x.key === r.key)).map((r) => ({ ...r, entity: e })));
  const add = (key: string, required = false) => {
    const c = byKey.get(key);
    if (!c) return;
    patch({ fields: [...f.fields, { key, label: c.label, required, multiple: false, default: '', hint: '', show: null }] });
  };
  const setTarget = (target: FormTarget, typeId = f.record_type_id ?? meta.record_types[0]?.id ?? null) => {
    const t = target === 'item' ? meta.record_types.find((x) => x.id === typeId) : undefined;
    const ok = new Set(meta.entities_of[target].filter((e) => !t || e === 'item' || (e === 'contact' ? t.link_contacts : t.link_companies)));
    const own = new Set(t?.fields.map((x) => x.key));
    // Another record type has other custom fields.
    const kept = f.fields.filter((x) => ok.has(x.key.split('.')[0]) && (!x.key.startsWith('item.custom.') || own.has(x.key)));
    const [first, label] = target === 'lead' ? ['lead.name', 'Your name'] : target === 'item' ? ['item.title', 'What is it about?'] : ['contact.name', 'Your name'];
    const enough = target === 'lead' ? ['lead.name', 'lead.first_name'] : ['contact.name', 'contact.first_name', 'company.name', 'item.title'];
    const next = kept.some((x) => enough.includes(x.key)) ? kept : [{ key: first, label, required: true, multiple: false, default: '', hint: '', show: null }, ...kept];
    patch({ target, record_type_id: t ? typeId : null, fields: pruneRules(next) });
  };

  const save = () =>
    once(async () => {
      setError('');
      try {
        const body = {
          name: f.name, target: f.target, fields: f.fields, duplicate_mode: f.duplicate_mode, consent_required: f.consent_required, consent_text: f.consent_text ?? '',
          hidden_names: hiddenText.split(/[\s,]+/).filter(Boolean), queue: f.queue, after_action: f.after_action, redirect_url: f.after_action === 'redirect' ? (f.redirect_url ?? '') : '',
          recaptcha_site_key: f.recaptcha_site_key ?? '', language: f.language, show_powered_by: f.show_powered_by, theme: f.theme, accent: f.accent,
          intro: f.intro ?? '', button_text: f.button_text ?? '', thank_you: f.thank_you ?? '', is_active: f.is_active,
          ...(f.target === 'item' ? { record_type_id: f.record_type_id } : {}), pipeline_id: f.pipeline_id, seller: f.seller, use_active_deal: f.use_active_deal,
          title: f.title ?? '', fail_message: f.fail_message ?? '', redirect_delay: f.redirect_delay, analytics_id: f.analytics_id ?? '',
          field_style: f.field_style, shadow: f.shadow, border_sides: f.border_sides, page_color: f.page_color,
        };
        const r = await api<WebForm>(`/web-forms/${f.id}`, { method: 'PUT', body });
        setF(r);
        setHiddenText(r.hidden_names.join(', '));
        setDirty(false);
        setSaved('Saved.');
        onSaved(r);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not save');
      }
    });

  const setAway = async (id: string, until: string) => {
    try {
      await api(`/web-forms/away/${id}`, { method: 'PUT', body: { until: until || null } });
      setPeople((p) => p.map((x) => (x.id === id ? { ...x, away_until: until || null } : x)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the away date');
    }
  };
  const toggleQueue = (id: string) => patch({ queue: f.queue.includes(id) ? f.queue.filter((x) => x !== id) : [...f.queue, id] });
  const moveQueue = (i: number, d: -1 | 1) => {
    const q = [...f.queue];
    const j = i + d;
    if (j < 0 || j >= q.length) return;
    [q[i], q[j]] = [q[j], q[i]];
    patch({ queue: q });
  };

  const preview: PublicInfo = {
    company, form_name: f.name, title: withSamples(f.title), intro: withSamples(f.intro), personal: false, prefill: NOTHING, fail_message: f.fail_message, redirect_delay: f.redirect_delay, analytics_id: null,
    field_style: f.field_style, shadow: f.shadow, border_sides: f.border_sides, page_color: f.page_color, thank_you: f.thank_you, button_text: f.button_text, language: f.language, theme: f.theme, accent: f.accent,
    show_powered_by: f.show_powered_by, after_action: f.after_action, redirect_url: f.redirect_url, hidden_names: [],
    recaptcha_site_key: meta.recaptcha_configured ? f.recaptcha_site_key || 'preview' : null,
    consent: f.consent_required && f.consent_text ? { text: f.consent_text, hash: '' } : null,
    fields: f.fields.map((x) => ({ ...x, type: byKey.get(x.key)?.type ?? 'text', options: byKey.get(x.key)?.options ?? [] })),
  };
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <button type="button" className="text-sm text-primary hover:underline" onClick={async () => (!dirty || (await confirmAction('Leave without saving your changes?'))) && onClose()}>← All forms</button>
          <h1 className="text-3xl font-semibold">{f.name}</h1>
        </div>
        <div className="flex items-center gap-2">
          {saved && <span role="status" className="text-sm text-success-strong">{saved}</span>}
          <Button variant="primary" onClick={() => void save()} loading={saving} disabled={!dirty}>Save form</Button>
        </div>
      </div>
      {error && <p role="alert" className="rounded-md border border-danger-line bg-danger-faint px-3 py-2 text-sm text-danger-strong">{error}</p>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
        <div className="flex flex-col gap-4">
          <section className={box} aria-label="General">
            <h2 className="text-md font-semibold">General</h2>
            <Labeled label="Form name"><input className={fieldClass} value={f.name} maxLength={120} onChange={(e) => patch({ name: e.target.value })} /></Labeled>
            <Labeled label="What the form creates">
              <select className={fieldClass} value={f.target} onChange={(e) => setTarget(e.target.value as FormTarget)}>
                {meta.targets.map((t) => <option key={t} value={t}>{TARGET_LABEL[t]}</option>)}
                {!meta.targets.includes(f.target) && <option value={f.target} disabled>{TARGET_LABEL[f.target]} (leads are turned off)</option>}
              </select>
            </Labeled>
            {f.target === 'item' && (
              <Labeled label="Record type">
                <select className={fieldClass} value={type ? type.id : ''} onChange={(e) => setTarget('item', e.target.value)}>
                  {!type && <option value="" disabled>Choose a record type</option>}
                  {meta.record_types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </Labeled>
            )}
            {f.target === 'item' && !type && <p role="alert" className="text-sm text-danger-text">The record type of this form was deleted, so the form is closed to visitors. Choose another.</p>}
            {f.target === 'deal' && meta.pipelines.length > 1 && (
              <Labeled label="Pipeline for new deals">
                <select className={fieldClass} value={f.pipeline_id ?? ''} onChange={(e) => patch({ pipeline_id: e.target.value || null })}>
                  <option value="">The default pipeline</option>
                  {meta.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </Labeled>
            )}
            {meta.crm_mode === 'simple' && <p className="text-sm text-ink-500">Leads are turned off for this company, so a form makes a deal with its contact.</p>}
            {f.target === 'quote' && <SellerSetting value={f.seller} onChange={(seller) => patch({ seller })} hint="The company of yours that quotes. If it is switched off later, the default seller quotes instead." />}
            <Labeled label="When the client is already in your CRM">
              <select className={fieldClass} value={f.duplicate_mode} onChange={(e) => patch({ duplicate_mode: e.target.value as DuplicateMode })}>
                {(Object.keys(DUPLICATE_LABEL) as DuplicateMode[]).filter((m) => m !== 'open_deal' || !['client', 'item'].includes(f.target) || f.duplicate_mode === m).map((m) => <option key={m} value={m}>{DUPLICATE_LABEL[m]}</option>)}
              </select>
            </Labeled>
            {f.target === 'deal' && (f.duplicate_mode === 'replace' || f.duplicate_mode === 'merge') && (
              <label className="flex items-center gap-2 text-base"><input type="checkbox" checked={f.use_active_deal} onChange={(e) => patch({ use_active_deal: e.target.checked })} /> Use the client’s active deal, don’t create a new one (the one made last)</label>
            )}
            {f.target === 'item' && <p className="text-sm text-ink-500">Every answer makes a new item; the choice above is about its contact and company.</p>}
            <p className="text-sm text-ink-500">A client is found by phone number or email (and GSTIN for companies), inside your company only. Every answer is written on the record’s timeline.</p>
            <label className="flex items-center gap-2 text-base"><input type="checkbox" checked={f.is_active} onChange={(e) => patch({ is_active: e.target.checked })} /> The form is open</label>
          </section>

          <section className={box} aria-label="Header and button">
            <h2 className="text-md font-semibold">Header and button</h2>
            <HeaderOptions f={f} patch={patch} />
          </section>

          <section className={box} aria-label="Fields">
            <h2 className="text-md font-semibold">Fields</h2>
            <p className="text-sm text-ink-500">Fields staff keep private, and fields that link to people or other records, are not offered here.</p>
            {unasked.length > 0 && (
              <div role="status" className="flex flex-col gap-2 rounded-md border border-warning-line bg-warning-faint p-3 text-sm">
                <p className="text-warning-strong">Your company requires {unasked.length === 1 ? 'a field' : 'fields'} this form does not ask for. New records from the form arrive with {unasked.length === 1 ? 'it' : 'them'} empty.</p>
                <ul className="flex flex-col gap-1">
                  {unasked.map((r) => (
                    <li key={r.key} className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        {ENTITY_LABEL[r.entity]}: <span className="font-medium">{r.label}</span>
                        {!r.can_ask && <span className="text-ink-500"> (only staff can fill this in)</span>}
                      </span>
                      {r.can_ask && (
                        <Button size="sm" aria-label={`Add ${r.label} to the form`} onClick={() => add(r.key, true)}>
                          Add to the form
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <ol className="flex flex-col gap-3">
              {f.fields.map((x, i) => {
                const c = byKey.get(x.key);
                const multi = c?.type === 'phones' || c?.type === 'emails' || c?.type === 'multilist';
                const before = f.fields.slice(0, i);
                return (
                  <li key={x.key} className="flex flex-col gap-2 rounded-md border border-line p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm text-ink-500">{ENTITY_LABEL[x.key.split('.')[0]]}: {c?.label ?? x.key}{c?.custom ? ' (custom)' : ''}</p>
                      <div className="flex gap-1">
                        <Button size="sm" aria-label={`Move ${x.label} up`} disabled={i === 0} onClick={() => move(i, -1)}>Up</Button>
                        <Button size="sm" aria-label={`Move ${x.label} down`} disabled={i === f.fields.length - 1} onClick={() => move(i, 1)}>Down</Button>
                        <Button size="sm" variant="danger" aria-label={`Remove ${x.label}`} onClick={() => remove(i)}>Remove</Button>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <Labeled label="Label"><input className={fieldClass} value={x.label} maxLength={120} onChange={(e) => setField(i, { label: e.target.value })} /></Labeled>
                      <Labeled label="Hint for the field"><input className={fieldClass} value={x.hint} maxLength={300} onChange={(e) => setField(i, { hint: e.target.value })} /></Labeled>
                      {c?.type !== 'boolean' && c?.type !== 'multilist' && <Labeled label="Default value"><input className={fieldClass} value={x.default} maxLength={500} onChange={(e) => setField(i, { default: e.target.value })} /></Labeled>}
                    </div>
                    <div className="flex flex-wrap gap-4 text-base">
                      <label className="flex items-center gap-2"><input type="checkbox" checked={x.required} onChange={(e) => setField(i, { required: e.target.checked })} /> Required</label>
                      {multi && <label className="flex items-center gap-2"><input type="checkbox" checked={x.multiple} onChange={(e) => setField(i, { multiple: e.target.checked })} /> Allow several values</label>}
                      {x.hint && <label className="flex items-center gap-2"><input type="checkbox" checked={!!x.hint_on_focus} onChange={(e) => setField(i, { hint_on_focus: e.target.checked })} /> Show the hint only while the field is in use</label>}
                      {REMEMBERED.includes(c?.type ?? '') && <label className="flex items-center gap-2"><input type="checkbox" checked={x.autocomplete === true} onChange={(e) => setField(i, { autocomplete: e.target.checked })} /> Autocomplete from last time</label>}
                    </div>
                    <ShowRulesEditor field={x} before={before} byKey={byKey} onChange={(show) => setField(i, { show })} />
                  </li>
                );
              })}
            </ol>
            <Labeled label="Add a field">
              <select className={fieldClass} value="" onChange={(e) => e.target.value && add(e.target.value)}>
                <option value="">Choose a field…</option>
                {addable.map((g) => (
                  <optgroup key={g.entity} label={ENTITY_LABEL[g.entity]}>
                    {g.fields.map((c) => <option key={c.key} value={c.key}>{c.label}{c.custom ? ' (custom)' : ''}</option>)}
                  </optgroup>
                ))}
              </select>
            </Labeled>
            <Labeled label="Page tags to keep (besides utm_source, utm_medium, utm_campaign, utm_content and utm_term)">
              <input className={fieldClass} placeholder="campaign_id, ad_group" value={hiddenText} onChange={(e) => { setHiddenText(e.target.value); setDirty(true); }} />
            </Labeled>
          </section>

          <section className={box} aria-label="Consent">
            <h2 className="text-md font-semibold">Consent (DPDP Act)</h2>
            <label className="flex items-center gap-2 text-base"><input type="checkbox" checked={f.consent_required} onChange={(e) => patch({ consent_required: e.target.checked })} /> Ask people to agree before sending</label>
            <Labeled label="Consent text"><textarea className={`${fieldClass} h-24 py-2`} value={f.consent_text ?? ''} maxLength={2000} onChange={(e) => patch({ consent_text: e.target.value })} /></Labeled>
            <p className="text-sm text-ink-500">The exact text shown, its version and the time are saved with every submission and shown on the record’s timeline. Version {f.consent_version}; it goes up when the text changes.</p>
          </section>

          <section className={box} aria-label="Owners">
            <h2 className="text-md font-semibold">Who gets the new record</h2>
            <p className="text-sm text-ink-500">Tick people to take turns, in this order. Anyone who is not an active member, or is away today, is skipped. If nobody can take it, your assignment rules decide.</p>
            <ul className="flex flex-col gap-2">
              {people.map((p) => {
                const pos = f.queue.indexOf(p.id);
                return (
                  <li key={p.id} className="flex flex-wrap items-center gap-2 text-base">
                    <label className="flex min-w-40 items-center gap-2"><input type="checkbox" checked={pos >= 0} onChange={() => toggleQueue(p.id)} /> {p.name}</label>
                    {pos >= 0 && (
                      <>
                        <span className="text-sm text-ink-500">#{pos + 1}</span>
                        <Button size="sm" aria-label={`Move ${p.name} up`} disabled={pos === 0} onClick={() => moveQueue(pos, -1)}>Up</Button>
                        <Button size="sm" aria-label={`Move ${p.name} down`} disabled={pos === f.queue.length - 1} onClick={() => moveQueue(pos, 1)}>Down</Button>
                      </>
                    )}
                    <label className="ml-auto flex items-center gap-2 text-sm">Away until
                      <input type="date" className={small} min={today} value={p.away_until ?? ''} onChange={(e) => void setAway(p.id, e.target.value)} />
                    </label>
                  </li>
                );
              })}
            </ul>
          </section>

          <section className={box} aria-label="After sending">
            <h2 className="text-md font-semibold">After sending</h2>
            <Labeled label="What happens">
              <select className={fieldClass} value={f.after_action} onChange={(e) => patch({ after_action: e.target.value as WebForm['after_action'] })}>
                <option value="message">Show a message</option><option value="redirect">Go to another page</option><option value="reset">Clear the form for another entry</option>
              </select>
            </Labeled>
            {f.after_action === 'redirect' && (
              <>
                <Labeled label="Page address"><input className={fieldClass} placeholder="https://example.in/thanks" value={f.redirect_url ?? ''} onChange={(e) => patch({ redirect_url: e.target.value })} /></Labeled>
                <Labeled label="Pause before going there, in seconds (0 to 60)"><input type="number" min={0} max={60} className={`${fieldClass} max-w-28`} value={f.redirect_delay} onChange={(e) => patch({ redirect_delay: Math.min(60, Math.max(0, Math.floor(Number(e.target.value)) || 0)) })} /></Labeled>
              </>
            )}
            {(f.after_action !== 'redirect' || f.redirect_delay > 0) && (
              <Labeled label={f.after_action === 'reset' ? 'Message shown briefly' : f.after_action === 'redirect' ? 'Message during the pause' : 'Message when it was sent'}><textarea className={`${fieldClass} h-20 py-2`} value={f.thank_you ?? ''} maxLength={1000} onChange={(e) => patch({ thank_you: e.target.value })} /></Labeled>
            )}
            <Labeled label="Message when it could not be sent"><textarea className={`${fieldClass} h-20 py-2`} placeholder="We could not send your answers. Please try again." value={f.fail_message ?? ''} maxLength={1000} onChange={(e) => patch({ fail_message: e.target.value })} /></Labeled>
            <p className="text-sm text-ink-500">Shown when the connection or our server fails. A wrong or missing answer still says what to correct.</p>
          </section>

          <section className={box} aria-label="Analytics">
            <h2 className="text-md font-semibold">Analytics</h2>
            <Labeled label="Google Analytics measurement ID"><input className={`${fieldClass} max-w-xs`} placeholder="G-ABC1234567" maxLength={17} value={f.analytics_id ?? ''} onChange={(e) => patch({ analytics_id: e.target.value.trim().toUpperCase() })} /></Labeled>
            <p className="text-sm text-ink-500">Counts visits and sent forms in your own Google Analytics. No answers are sent to Google. {f.consent_required ? 'It starts only after the visitor ticks the consent box, so say in the consent text that you use it.' : 'Turn on consent above to start it only after the visitor agrees.'}</p>
          </section>

          <section className={box} aria-label="Protection">
            <h2 className="text-md font-semibold">Protection</h2>
            <p className="text-sm text-ink-500">A hidden trap field and a limit of ten sends a minute from one address are always on.</p>
            {meta.recaptcha_configured ? (
              <Labeled label="reCAPTCHA site key (leave empty to turn reCAPTCHA off for this form)"><input className={fieldClass} value={f.recaptcha_site_key ?? ''} onChange={(e) => patch({ recaptcha_site_key: e.target.value })} /></Labeled>
            ) : (
              <p role="status" className="rounded-md border border-warning-line bg-warning-faint px-3 py-2 text-sm text-warning-strong">reCAPTCHA is not set up. Ask whoever runs the server to set RECAPTCHA_SECRET. Until then, this form is not checked by reCAPTCHA.</p>
            )}
          </section>

          <section className={box} aria-label="Look">
            <h2 className="text-md font-semibold">Look</h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Labeled label="Language of built-in texts"><select className={fieldClass} value={f.language} onChange={(e) => patch({ language: e.target.value as 'en' | 'hi' })}><option value="en">English</option><option value="hi">हिन्दी (Hindi)</option></select></Labeled>
              <Labeled label="Theme"><select className={fieldClass} value={f.theme} onChange={(e) => patch({ theme: e.target.value as 'light' | 'dark' })}><option value="light">Light</option><option value="dark">Dark</option></select></Labeled>
            </div>
            <LookOptions f={f} patch={patch} />
            <fieldset>
              <legend className="mb-1 text-sm font-medium text-ink-700">Colour</legend>
              <div className="flex flex-wrap items-center gap-2">
                {meta.accents.map((a) => (
                  <button key={a} type="button" aria-label={a} aria-pressed={f.accent === a} onClick={() => { setHex(''); patch({ accent: a }); }}
                    className={`size-8 rounded-full border-2 ${f.accent === a ? 'border-ink' : 'border-line'}`} style={{ background: ACCENT_HEX[a] }} />
                ))}
                <input className={`${small} w-28`} aria-label="Colour code" placeholder="#1A56DB" value={hex} onChange={(e) => { const v = e.target.value; if (!/^#?[0-9A-Fa-f]{0,6}$/.test(v)) return; const w = v && !v.startsWith('#') ? `#${v}` : v; setHex(w); if (/^#[0-9A-Fa-f]{6}$/.test(w)) patch({ accent: w }); }} />
              </div>
            </fieldset>
            <label className="flex items-center gap-2 text-base"><input type="checkbox" checked={f.show_powered_by} onChange={(e) => patch({ show_powered_by: e.target.checked })} /> Show “Powered by [Your Brand]”</label>
          </section>
        </div>

        <aside className="lg:sticky lg:top-4 lg:self-start" aria-label="Preview">
          <p className="mb-2 text-sm font-medium text-ink-700">Preview (nothing is sent)</p>
          <WebFormView info={preview} preview />
        </aside>
      </div>
    </div>
  );
}
