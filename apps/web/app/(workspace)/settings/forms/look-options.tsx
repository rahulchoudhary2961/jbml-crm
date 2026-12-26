'use client';

import { useRef } from 'react';
import { Button, Labeled, fieldClass } from '@/components/ui';
import { LOOKS, PERSONAL_TAGS, type Side, type WebForm } from '@/lib/web-forms';

const small = 'h-8 rounded-md border border-line bg-surface px-2 text-sm focus-visible:outline-none focus-visible:ring';
const SIDES: Side[] = ['top', 'right', 'bottom', 'left'];
type Props = { f: WebForm; patch: (p: Partial<WebForm>) => void };

/** The look beyond theme and colour (CRM-01): ready-made looks, field style, shadow, borders and the page behind the form. */
export function LookOptions({ f, patch }: Props) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium text-ink-700">Start from a look</span>
        {LOOKS.map((l) => <Button key={l.id} size="sm" onClick={() => patch(l.look)}>{l.name}</Button>)}
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Labeled label="Field style">
          <select className={fieldClass} value={f.field_style} onChange={(e) => patch({ field_style: e.target.value as WebForm['field_style'] })}><option value="standard">Standard (boxes)</option><option value="modern">Modern (filled, with a line)</option></select>
        </Labeled>
        <label className="flex flex-col gap-1 text-sm font-medium text-ink-700">Page background
          <span className="flex items-center gap-2 font-normal">
            <input type="color" aria-label="Page background colour" className="h-9 w-14 rounded-md border border-line bg-surface p-1" value={f.page_color ?? (f.theme === 'dark' ? '#0A0A0A' : '#F8F8F8')} onChange={(e) => patch({ page_color: e.target.value.toUpperCase() })} />
            {f.page_color ? <><span>{f.page_color}</span><Button size="sm" onClick={() => patch({ page_color: null })}>Use the theme’s</Button></> : <span className="text-ink-500">From the theme</span>}
          </span>
        </label>
      </div>
      <fieldset className="flex flex-wrap items-center gap-4 text-base">
        <legend className="mb-1 text-sm font-medium text-ink-700">Borders</legend>
        {SIDES.map((s) => (
          <label key={s} className="flex items-center gap-2 capitalize">
            <input type="checkbox" checked={f.border_sides.includes(s)} onChange={(e) => patch({ border_sides: SIDES.filter((x) => (x === s ? e.target.checked : f.border_sides.includes(x))) })} /> {s}
          </label>
        ))}
      </fieldset>
      <label className="flex items-center gap-2 text-base"><input type="checkbox" checked={f.shadow} onChange={(e) => patch({ shadow: e.target.checked })} /> Shadow around the form</label>
    </>
  );
}

/** The title and the subtitle, with tags a personal link fills in. */
export function HeaderOptions({ f, patch }: Props) {
  return (
    <>
      <TagField label="Title" hint="Empty: your company’s name" value={f.title ?? ''} max={200} onChange={(title) => patch({ title })} />
      <TagField label="Subtitle" value={f.intro ?? ''} max={1000} multiline onChange={(intro) => patch({ intro })} />
      <Labeled label="Button text"><input className={fieldClass} maxLength={40} placeholder="Send" value={f.button_text ?? ''} onChange={(e) => patch({ button_text: e.target.value })} /></Labeled>
      <p className="text-sm text-ink-500">Tags are filled in only when a client opens the form with a personal link. Make one from the ⋯ menu on a deal: it works for 14 days, greets the client and fills in their name and company. Opened any other way, the tags are left out.</p>
    </>
  );
}

function TagField({ label, hint, value, max, multiline = false, onChange }: { label: string; hint?: string; value: string; max: number; multiline?: boolean; onChange: (v: string) => void }) {
  const box = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  // Until someone has put the cursor in the box, a tag goes at the end.
  const placed = useRef(false);
  const insert = (tag: string) => {
    const at = (placed.current ? box.current?.selectionStart : null) ?? value.length;
    const end = (placed.current ? box.current?.selectionEnd : null) ?? at;
    const next = value.slice(0, at) + tag + value.slice(end);
    if (next.length > max) return;
    onChange(next);
    requestAnimationFrame(() => { box.current?.focus(); box.current?.setSelectionRange(at + tag.length, at + tag.length); });
  };
  const props = { ref: box, value, maxLength: max, placeholder: hint, onFocus: () => { placed.current = true; }, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(e.target.value) };
  return (
    <div className="flex flex-col gap-1">
      <Labeled label={label}>{multiline ? <textarea {...props} className={`${fieldClass} h-20 py-2`} /> : <input {...props} className={fieldClass} />}</Labeled>
      <select className={`${small} self-start`} aria-label={`Add a personal tag to the ${label.toLowerCase()}`} value="" onChange={(e) => e.target.value && insert(e.target.value)}>
        <option value="">Add a personal tag…</option>
        {PERSONAL_TAGS.map((t) => <option key={t.tag} value={t.tag}>{t.label}</option>)}
      </select>
    </div>
  );
}
