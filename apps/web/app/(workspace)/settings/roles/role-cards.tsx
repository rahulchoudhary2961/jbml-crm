'use client';

import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { LEVEL_LABEL, type Level, type StageAction } from '@/lib/access';

export const roleField = 'h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';
const LEVELS: Level[] = ['none', 'own', 'shared', 'all'];

/** One level with its name above it. `follow` adds a first choice that takes the setting off, so another answer holds ("Same as Edit"). */
export function LevelSelect({ label, about, value, follow, disabled, onChange }: { label: string; about: string; value: Level | null; follow?: string; disabled: boolean; onChange: (l: Level | null) => void }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm text-ink-500">
      {label}
      <select aria-label={`${label}: ${about}`} disabled={disabled} className={cn(roleField, 'w-full min-w-0 px-2 text-ink')} value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : (e.target.value as Level))}>
        {follow && <option value="">{follow}</option>}
        {LEVELS.map((l) => (
          <option key={l} value={l}>
            {LEVEL_LABEL[l]}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Check({ label, about, checked, disabled, onChange }: { label: string; about?: string; checked: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-base">
      <input type="checkbox" aria-label={about ? `${label}: ${about}` : undefined} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

/** A yes-or-no answer that can also follow the answer above it. */
export function YesNoSelect({ label, about, value, follow, disabled, onChange }: { label: string; about: string; value: Level | null; follow: string; disabled: boolean; onChange: (l: Level | null) => void }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm text-ink-500">
      {label}
      <select aria-label={`${label}: ${about}`} disabled={disabled} className={cn(roleField, 'w-full min-w-0 px-2 text-ink')} value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : (e.target.value as Level))}>
        <option value="">{follow}</option>
        <option value="all">Yes</option>
        <option value="none">No</option>
      </select>
    </label>
  );
}

/** Four levels side by side on a wide screen, two by two on a phone. */
export const LevelGrid = ({ children }: { children: ReactNode }) => <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">{children}</div>;

/** One kind of record: closed it says in a line what the role may do, open it holds the settings. */
export function KindCard({ title, summary, open = false, children }: { title: string; summary: string; open?: boolean; children: ReactNode }) {
  return (
    <details className="rounded-lg border border-line bg-surface" open={open}>
      <summary className="cursor-pointer rounded-lg p-3 hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring">
        <span className="text-md font-semibold">{title}</span>
        <span className="ml-2 text-sm text-ink-500">{summary}</span>
      </summary>
      <div className="flex flex-col gap-3 border-t border-line p-3">{children}</div>
    </details>
  );
}

/** A part of a card that most roles never need: closed, with a count of what is set in it. */
export function Extra({ title, count, help, children }: { title: string; count: number; help: string; children: ReactNode }) {
  return (
    <details className="rounded-md border border-line">
      <summary className="cursor-pointer rounded-md px-3 py-2 text-base hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring">
        {title}
        <span className="ml-2 text-sm text-ink-500">{count ? `${count} set` : 'None set'}</span>
      </summary>
      <div className="flex flex-col gap-3 border-t border-line p-3">
        <p className="text-sm text-ink-500">{help}</p>
        {children}
      </div>
    </details>
  );
}

export interface RoleStage {
  key: string;
  name: string;
  pipeline_id?: string;
  note?: 'payments';
}
export type StageRules = Record<string, Partial<Record<StageAction, Level>>>;
const STAGE_FIELDS: [StageAction, string][] = [['read', 'View'], ['edit', 'Edit'], ['move', 'Move out'], ['enter', 'Move in'], ['delete', 'Delete']];

/** The stages where a role differs. Only those are shown; the rest follow the levels above. */
export function StageRulesEditor({ what, stages, rules, pipelineName, disabled, onChange }: {
  what: string;
  stages: RoleStage[];
  rules: StageRules;
  pipelineName?: (id: string) => string;
  disabled: boolean;
  onChange: (stage: string, action: StageAction, level: Level | null) => void;
}) {
  const [added, setAdded] = useState<string[]>([]);
  const [pick, setPick] = useState('');
  const nameOf = (s: RoleStage) => (s.pipeline_id && pipelineName ? `${pipelineName(s.pipeline_id)}: ${s.name}` : s.name);
  const has = (s: RoleStage) => Object.keys(rules[s.key] ?? {}).length > 0;
  const shown = stages.filter((s) => has(s) || added.includes(s.key));
  const free = stages.filter((s) => !shown.includes(s));
  return (
    <Extra title="Different at single stages" count={stages.filter(has).length} help={`Use this when ${what} in one stage need other rules, for example when only managers may move into the last stage. “As above” keeps the general level.`}>
      {shown.map((s) => (
        <fieldset key={s.key} disabled={disabled} className="rounded-md border border-line p-3">
          <legend className="px-1 text-base font-medium">{nameOf(s)}</legend>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
            {STAGE_FIELDS.map(([a, label]) =>
              s.note === 'payments' && a === 'enter' ? (
                <p key={a} className="flex flex-col gap-1 text-sm text-ink-500">
                  {label}
                  <span className="flex h-9 items-center text-ink-700">By payments only</span>
                </p>
              ) : (
                <LevelSelect key={a} label={label} about={`${what} in ${nameOf(s)}`} follow="As above" value={rules[s.key]?.[a] ?? null} disabled={disabled} onChange={(l) => onChange(s.key, a, l)} />
              ),
            )}
          </div>
          {!disabled && (
            <div className="mt-2">
              <Button
                size="sm"
                aria-label={`Remove the rules for ${nameOf(s)}`}
                onClick={() => {
                  for (const [a] of STAGE_FIELDS) if (rules[s.key]?.[a] !== undefined) onChange(s.key, a, null);
                  setAdded((x) => x.filter((k) => k !== s.key));
                }}
              >
                Remove these rules
              </Button>
            </div>
          )}
        </fieldset>
      ))}
      {!disabled && free.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label={`Stage to set rules for: ${what}`} className={cn(roleField, 'min-w-0 max-w-full')} value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Choose a stage</option>
            {free.map((s) => (
              <option key={s.key} value={s.key}>
                {nameOf(s)}
              </option>
            ))}
          </select>
          <Button
            size="sm"
            disabled={!pick}
            onClick={() => {
              setAdded((x) => [...x, pick]);
              setPick('');
            }}
          >
            Add rules for this stage
          </Button>
        </div>
      )}
    </Extra>
  );
}
