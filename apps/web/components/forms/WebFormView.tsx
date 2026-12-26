'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { TEXTS, lookVars, visibleKeys, type PublicField, type PublicInfo, type Side } from '@/lib/web-forms';
import { useOnce } from '@/lib/use-once';
import { browserHint, loadAnalytics, readSaved, saveAnswers, tellAnalytics } from './form-browser';

type Answer = string | string[] | boolean;
type Phase = 'form' | 'sent' | 'many' | 'closed';

const box =
  'w-full px-3 py-2 text-base text-[var(--f-text)] placeholder:text-ink-placeholder focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--f-acc)]';
/** The two field styles: a box, or a filled field with a line under it. */
const INPUT = {
  standard: `${box} rounded-md border border-[var(--f-line)] bg-[var(--f-input)]`,
  modern: `${box} rounded-t-md border-b-2 border-[var(--f-line)] bg-[var(--f-page)] focus-visible:border-[var(--f-acc)]`,
};

/** The page names the form takes from its address: campaign tags and any names the admin listed. */
function hiddenFromAddress(names: string[]): Record<string, string> {
  const q = new URLSearchParams(window.location.search);
  const out: Record<string, string> = {};
  for (const n of names) {
    const v = q.get(n);
    if (v) out[n] = v.slice(0, 200);
  }
  return out;
}

/**
 * A web form as the visitor sees it (CRM-01), also used for the live preview in the builder. All of its look comes from CSS variables set
 * here, so nothing leaks into the rest of the app. In preview, nothing is sent.
 */
export function WebFormView({ info, formKey, preview = false, personal = null }: { info: PublicInfo; formKey?: string; preview?: boolean; personal?: string | null }) {
  const t = TEXTS[info.language] ?? TEXTS.en;
  const [values, setValues] = useState<Record<string, Answer>>({});
  const [consent, setConsent] = useState(false);
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<Phase>('form');
  const [honey, setHoney] = useState('');
  const [leaving, setLeaving] = useState<{ url: string; seconds: number } | null>(null);
  const [busy, once] = useOnce();
  const root = useRef<HTMLDivElement>(null);
  const captchaBox = useRef<HTMLDivElement>(null);
  const widget = useRef<number | null>(null);

  // Start from the defaults the admin set, then what this browser remembers, then what a personal link fills in.
  useEffect(() => {
    const v: Record<string, Answer> = {};
    for (const f of info.fields) if (f.default) v[f.key] = f.multiple ? [f.default] : f.default;
    if (!preview && info.after_action !== 'reset') Object.assign(v, readSaved(formKey, info.fields));
    setValues({ ...v, ...info.prefill });
  }, [info.fields, info.prefill, info.after_action, formKey, preview]);

  // Google Analytics, only by its measurement ID, and not before the visitor agrees when the form asks for consent.
  const agreed = !info.consent || consent;
  useEffect(() => {
    if (!preview && info.analytics_id && agreed) loadAnalytics(info.analytics_id);
  }, [preview, info.analytics_id, agreed]);

  // The pause before a redirect.
  useEffect(() => {
    if (!leaving) return;
    if (leaving.seconds <= 0) return leave(leaving.url);
    const id = setTimeout(() => setLeaving((x) => x && { ...x, seconds: x.seconds - 1 }), 1000);
    return () => clearTimeout(id);
  }, [leaving]);

  const shown = useMemo(() => visibleKeys(info.fields, values), [info.fields, values]);
  const set = (key: string, v: Answer) => setValues((p) => ({ ...p, [key]: v }));

  // Inside an embed, tell the page how tall the form is.
  useEffect(() => {
    if (preview || !root.current || window.parent === window) return;
    const el = root.current;
    const post = () => window.parent.postMessage({ type: 'crm-form-height', key: formKey, height: Math.ceil(el.getBoundingClientRect().height) + 32 }, '*');
    const ro = new ResizeObserver(post);
    ro.observe(el);
    post();
    return () => ro.disconnect();
  }, [preview, formKey]);

  // reCAPTCHA (v2 checkbox), only when the company has set it up.
  const siteKey = info.recaptcha_site_key;
  useEffect(() => {
    if (preview || !siteKey || phase !== 'form') return;
    type G = { ready: (f: () => void) => void; render: (el: HTMLElement, o: object) => number };
    const render = () => {
      const g = (window as unknown as { grecaptcha?: G }).grecaptcha;
      if (!g || !captchaBox.current || widget.current !== null) return;
      g.ready(() => {
        if (captchaBox.current && widget.current === null) widget.current = g.render(captchaBox.current, { sitekey: siteKey, callback: (x: string) => setToken(x), 'expired-callback': () => setToken('') });
      });
    };
    if ((window as unknown as { grecaptcha?: unknown }).grecaptcha) render();
    else {
      const s = document.createElement('script');
      s.src = 'https://www.google.com/recaptcha/api.js?render=explicit';
      s.async = true;
      s.onload = render;
      document.head.appendChild(s);
    }
    return () => { widget.current = null; };
  }, [siteKey, preview, phase]);

  const submit = () =>
    once(async () => {
      if (preview) return;
      setError('');
      for (const f of info.fields) {
        if (!shown.has(f.key) || !f.required) continue;
        const v = values[f.key];
        const empty = f.type === 'boolean' ? v !== true : Array.isArray(v) ? v.every((x) => !x.trim()) : !String(v ?? '').trim();
        if (empty) return setError(`${f.label}: ${t.required}`);
      }
      if (info.consent && !consent) return setError(t.consentFirst);
      if (siteKey && !token) return setError(t.robot);
      const failed = info.fail_message || t.failed;
      try {
        const res = await fetch(`/api/public/forms/${encodeURIComponent(formKey ?? '')}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            values: Object.fromEntries(Object.entries(values).filter(([k]) => shown.has(k))),
            hidden: hiddenFromAddress(info.hidden_names), consent: info.consent ? consent : undefined, consent_hash: info.consent?.hash,
            captcha: token || undefined, website: honey, personal: personal ?? undefined,
          }),
        }).catch(() => {
          throw new Error(failed);
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 429) return setPhase('many');
        if (res.status === 410) return setPhase('closed');
        // What the visitor can put right keeps its own words; for anything else the company's message shows.
        if (res.status >= 500) throw new Error(failed);
        if (!res.ok) throw new Error(Array.isArray(data.message) ? data.message.join(', ') : data.message || failed);
        if (info.analytics_id && agreed) tellAnalytics(info.analytics_id);
        if (info.after_action !== 'reset') saveAnswers(formKey, info.fields, values);
        const after = data.after as { action?: string; redirect_url?: string | null } | null;
        if (after?.action === 'redirect' && after.redirect_url && /^https?:\/\//i.test(after.redirect_url)) {
          if (info.redirect_delay > 0) setLeaving({ url: after.redirect_url, seconds: info.redirect_delay });
          else leave(after.redirect_url);
          return setPhase('sent');
        }
        if (after?.action === 'reset' || info.after_action === 'reset') {
          setValues({});
          setConsent(false);
          setToken('');
          widget.current = null;
          setError('');
          setPhase('sent');
          setTimeout(() => setPhase((p) => (p === 'sent' ? 'form' : p)), 4000);
          return;
        }
        setPhase('sent');
      } catch (err) {
        setError(err instanceof Error ? err.message : failed);
        const g = (window as unknown as { grecaptcha?: { reset: (w?: number) => void } }).grecaptcha;
        if (siteKey && g && widget.current !== null) { g.reset(widget.current); setToken(''); }
      }
    });

  const style = lookVars(info.theme, info.accent, info.page_color) as React.CSSProperties;
  const side = (s: Side) => (info.border_sides.includes(s) ? '1px' : '0');
  const field = INPUT[info.field_style] ?? INPUT.standard;
  return (
    <div style={style} className={preview ? 'rounded-lg bg-[var(--f-page)] p-4' : 'flex min-h-screen justify-center bg-[var(--f-page)] p-3 sm:items-center sm:p-4'}>
      <div ref={root} style={{ borderWidth: `${side('top')} ${side('right')} ${side('bottom')} ${side('left')}` }}
        className={`h-fit w-full max-w-md rounded-lg border-solid border-[var(--f-line)] bg-[var(--f-card)] p-5 text-[var(--f-text)] sm:p-6 ${info.shadow ? 'shadow' : ''}`}>
        {phase === 'closed' ? (
          <div role="alert" className="flex flex-col gap-1">
            <h1 className="text-xl font-semibold">{t.closedTitle}</h1>
            <p className="text-base text-[var(--f-muted)]">{t.closed}</p>
          </div>
        ) : phase === 'many' ? (
          <div role="alert" className="flex flex-col gap-2">
            <h1 className="text-xl font-semibold">{t.tooMany}</h1>
            <p className="text-base text-[var(--f-muted)]">{t.tooManyText}</p>
            <button type="button" className="h-9 self-start rounded-md border border-[var(--f-line)] px-4 text-base" onClick={() => setPhase('form')}>{t.retry}</button>
          </div>
        ) : phase === 'sent' ? (
          <div role="status" className="flex flex-col gap-2">
            <h1 className="text-2xl font-semibold">{t.thanks}</h1>
            <p className="text-base text-[var(--f-muted)]">{info.after_action === 'reset' ? t.sentAgain : info.thank_you || t.defaultThanks(info.company)}</p>
            {leaving && (
              <p className="flex flex-wrap items-center gap-2 text-sm text-[var(--f-muted)]">
                <span aria-hidden="true">{t.leaving(leaving.seconds)}</span>
                <button type="button" className="rounded-md border border-[var(--f-line)] px-3 py-1 text-[var(--f-text)]" onClick={() => leave(leaving.url)}>{t.goNow}</button>
              </p>
            )}
          </div>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="flex flex-col gap-4" noValidate>
            <div>
              <h1 className="text-2xl font-semibold">{info.title || info.company}</h1>
              <p className="text-sm text-[var(--f-muted)]">{info.title ? info.company : info.form_name}</p>
              {info.intro && <p className="mt-2 whitespace-pre-line text-base text-[var(--f-muted)]">{info.intro}</p>}
            </div>
            {info.fields.filter((f) => shown.has(f.key)).map((f) => (
              <FieldInput key={f.key} f={f} input={field} remember={info.after_action !== 'reset'} value={values[f.key]} onChange={(v) => set(f.key, v)} t={t} />
            ))}
            {/* Hidden from people; bots that fill it in are ignored. */}
            <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" value={honey} onChange={(e) => setHoney(e.target.value)} />
            {info.consent && (
              <label className="flex items-start gap-2 rounded-md border border-[var(--f-line)] p-3 text-sm">
                <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-[var(--f-acc)]" checked={consent} onChange={(e) => setConsent(e.target.checked)} aria-label={t.consent} />
                <span><span className="font-medium">{t.consent}. </span>{info.consent.text}</span>
              </label>
            )}
            {siteKey && (preview ? <p className="rounded-md border border-dashed border-[var(--f-line)] p-3 text-sm text-[var(--f-muted)]">reCAPTCHA appears here.</p> : <div ref={captchaBox} />)}
            {error && <p role="alert" className="text-sm text-[var(--f-danger)]">{error}</p>}
            <button type="submit" disabled={busy} className="h-10 rounded-md bg-[var(--f-acc)] px-4 text-base font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:opacity-60">
              {busy ? t.sending : info.button_text || t.send}
            </button>
          </form>
        )}
        {info.show_powered_by && <p className="mt-4 text-center text-xs text-[var(--f-muted)]">{t.powered} [Your Brand]</p>}
      </div>
    </div>
  );
}

/** To the page the company chose, out of the embed when the browser allows it. */
function leave(url: string) {
  try { (window.top ?? window).location.href = url; } catch { window.location.href = url; }
}

function FieldInput({ f, input, remember, value, onChange, t }: { f: PublicField; input: string; remember: boolean; value: Answer | undefined; onChange: (v: Answer) => void; t: (typeof TEXTS)['en'] | (typeof TEXTS)['hi'] }) {
  const id = `f-${f.key.replace(/\./g, '-')}`;
  const label = (
    <span className="text-sm font-medium">
      {f.label}
      {!f.required && <span className="ml-1 font-normal text-[var(--f-muted)]">({t.optional})</span>}
    </span>
  );
  // A hint that shows on focus keeps its place, so the page does not jump. It is read out with the field either way.
  const hintClass = `text-xs text-[var(--f-muted)] ${f.hint_on_focus ? 'invisible group-focus-within:visible group-hover:visible' : ''}`;
  const hint = f.hint && f.type !== 'boolean' ? <span id={`${id}-hint`} className={hintClass}>{f.hint}</span> : null;
  const autoComplete = browserHint(f, remember);
  const common = { id, autoComplete, 'aria-describedby': f.hint ? `${id}-hint` : undefined, required: f.required };
  const str = typeof value === 'string' ? value : '';
  const list = Array.isArray(value) ? value : [];

  if (f.type === 'boolean') {
    return (
      <label className="group flex items-start gap-2 text-base">
        <input type="checkbox" className="mt-1 size-4 accent-[var(--f-acc)]" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
        <span>{f.label}{f.hint && <span className={`block ${hintClass}`}>{f.hint}</span>}</span>
      </label>
    );
  }
  if (f.type === 'multilist') {
    return (
      <fieldset className="group flex flex-col gap-1">
        <legend className="mb-1">{label}</legend>
        {f.options.map((o) => (
          <label key={o.code} className="flex items-center gap-2 text-base">
            <input type="checkbox" className="size-4 accent-[var(--f-acc)]" checked={list.includes(o.code)} onChange={(e) => onChange(e.target.checked ? [...list, o.code] : list.filter((x) => x !== o.code))} />
            {o.label}
          </label>
        ))}
        {hint}
      </fieldset>
    );
  }
  if ((f.type === 'phones' || f.type === 'emails') && f.multiple) {
    const items = list.length ? list : [''];
    return (
      <div className="group flex flex-col gap-1">
        <label htmlFor={id}>{label}</label>
        {items.map((v, i) => (
          <input key={i} {...common} id={i === 0 ? id : `${id}-${i}`} aria-label={`${f.label} ${i + 1}`} type={f.type === 'phones' ? 'tel' : 'email'} className={input} value={v} onChange={(e) => onChange(items.map((x, j) => (j === i ? e.target.value : x)))} />
        ))}
        {items.length < 10 && <button type="button" className="self-start text-sm text-[var(--f-acc)] underline" onClick={() => onChange([...items, ''])}>{t.add}</button>}
        {hint}
      </div>
    );
  }
  const body =
    f.type === 'longtext' ? <textarea {...common} className={`${input} min-h-24`} value={str} onChange={(e) => onChange(e.target.value)} />
    : f.type === 'list' ? (
      <select {...common} className={input} value={str} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t.choose}</option>
        {f.options.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
      </select>
    ) : (
      <input
        {...common}
        className={input}
        value={typeof value === 'string' ? value : list[0] ?? ''}
        onChange={(e) => onChange(f.multiple || e.target.value === undefined ? [e.target.value] : e.target.value)}
        type={f.type === 'phones' ? 'tel' : f.type === 'emails' ? 'email' : f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : f.type === 'datetime' ? 'datetime-local' : 'text'}
        inputMode={f.type === 'money' ? 'decimal' : undefined}
      />
    );
  return (
    <div className="group flex flex-col gap-1">
      <label htmlFor={id} className="flex flex-col">{label}</label>
      {body}
      {hint}
    </div>
  );
}
