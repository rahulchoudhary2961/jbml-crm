'use client';

import { useState, type ReactNode } from 'react';
import { cn } from '@/components/ui/cn';
import { arrange, chooseLayout, fieldLabels, useFormLayout, type FormEntity, type LayoutSection } from '@/lib/form-layouts';

export interface FieldNode {
  node: ReactNode;
  /** Spans both columns. */
  wide?: boolean;
}

/** Switches between the standard layout, the person's own and the ones given to them (ADM-13). What is typed in the form stays. */
function LayoutSwitch({ entity, pipelineId, options, current }: { entity: FormEntity; pipelineId?: string | null; options: { id: string; name: string }[]; current?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="flex flex-col items-end gap-1">
      <label className="flex items-center gap-2 text-sm text-ink-500">
        Form layout
        <select
          className="h-7 max-w-48 rounded-md border border-line bg-surface px-2 text-sm text-ink focus-visible:outline-none focus-visible:ring"
          value={current}
          disabled={busy}
          onChange={async (e) => {
            setBusy(true);
            setError('');
            await chooseLayout(entity, pipelineId, e.target.value).catch((err) => setError(err instanceof Error ? err.message : 'Could not switch the layout'));
            setBusy(false);
          }}
        >
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      </label>
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
    </div>
  );
}

/**
 * The fields of a record form, arranged as the person's layout says (ADM-13): the one they switched to or were given, else the one they made, else the deal pipeline's, else the
 * company's, else the built-in order. `nodes` are the form's standard fields by key; `customNodes` its custom fields by code.
 * `mustShow` lists fields that cannot be hidden (a required custom field would make the form impossible to save).
 */
export function LayoutFields({
  entity,
  pipelineId,
  nodes,
  customNodes,
  mustShow,
  columns = 2,
}: {
  entity: FormEntity;
  pipelineId?: string | null;
  nodes: Record<string, FieldNode>;
  customNodes: Record<string, FieldNode>;
  mustShow?: string[];
  /** One column for narrow side forms. */
  columns?: 1 | 2;
}) {
  const answer = useFormLayout(entity, pipelineId);
  const all = { ...nodes, ...customNodes };
  // Built-in order: the standard fields as listed for the editor, then custom fields in their own section.
  const standardKeys = Object.keys(fieldLabels(entity));
  const defaults: LayoutSection[] = [
    { id: 'main', title: 'Details', fields: standardKeys },
    { id: 'custom', title: 'Custom fields', fields: Object.keys(customNodes) },
  ];
  const sections = arrange(answer?.layout ?? null, defaults, new Set(Object.keys(all)), new Set([...(answer?.fields.locked ?? []), ...(mustShow ?? [])]));
  const titled = sections.length > 1 || !!answer?.layout;
  return (
    <div className="flex flex-col gap-4">
      {(answer?.options?.length ?? 0) > 1 && <LayoutSwitch entity={entity} pipelineId={pipelineId} options={answer!.options!} current={answer!.current} />}
      {sections.map((s) => (
        <section key={s.id} aria-label={s.title} className="flex flex-col gap-3">
          {titled && <h3 className="border-b border-line pb-1 text-sm font-medium text-ink-700">{s.title}</h3>}
          <div className={cn('grid grid-cols-1 gap-3', columns === 2 && 'md:grid-cols-2')}>
            {s.fields.map((k) => (
              <div key={k} className={cn('min-w-0', columns === 2 && all[k].wide && 'md:col-span-2')}>
                {all[k].node}
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
