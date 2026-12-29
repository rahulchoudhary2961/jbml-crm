'use client';

import { useState } from 'react';
import { fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { activePeople, type Person } from '@/lib/tasks';

const FEW = 12;

/** Tick several colleagues. In a bigger company a search box narrows the list; the ones chosen always show. */
export function PeoplePicker({ label, people, value, onChange, exclude = [], disabled }: { label: string; people: Person[]; value: string[]; onChange: (ids: string[]) => void; exclude?: string[]; disabled?: boolean }) {
  const [q, setQ] = useState('');
  const options = activePeople(people).filter((p) => !exclude.includes(p.id));
  const many = options.length > FEW;
  const word = q.trim().toLowerCase();
  const matches = options.filter((p) => !value.includes(p.id) && (!word || p.name.toLowerCase().includes(word) || p.email.toLowerCase().includes(word)));
  const shown = many ? [...options.filter((p) => value.includes(p.id)), ...matches.slice(0, FEW)] : options;
  return (
    <fieldset className="flex min-w-0 flex-col gap-1" disabled={disabled}>
      <legend className="text-sm font-medium text-ink-700">{label}</legend>
      {options.length === 0 ? (
        <p className="text-sm text-ink-500">No one else in the company yet. Invite colleagues to add them.</p>
      ) : (
        <>
          {many && <input type="search" aria-label={`Find people: ${label}`} placeholder="Find by name or email" className={cn(fieldClass, 'mb-1')} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />}
          <div className="flex flex-wrap gap-2">
            {shown.map((p) => {
              const on = value.includes(p.id);
              return (
                <label key={p.id} className={cn('inline-flex cursor-pointer items-center gap-2 rounded-full border px-2 py-1 text-sm', on ? 'border-primary bg-surface-subtle' : 'border-line bg-surface')}>
                  <input type="checkbox" className="h-4 w-4" checked={on} onChange={() => onChange(on ? value.filter((id) => id !== p.id) : [...value, p.id])} />
                  {p.name}
                </label>
              );
            })}
          </div>
          {many && matches.length > FEW && <p className="text-sm text-ink-500">{matches.length - FEW} more. Type a name to find them.</p>}
          {many && word && matches.length === 0 && <p className="text-sm text-ink-500">Nobody else has that name.</p>}
        </>
      )}
    </fieldset>
  );
}
