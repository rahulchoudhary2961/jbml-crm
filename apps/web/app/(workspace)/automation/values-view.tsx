'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, Labeled, Modal, Skeleton, confirmAction, fieldBase, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { valueField } from '@/components/crm/RuleSettings';
import { Captioned, ManyValues, ValueInput } from '@/components/crm/ValueInput';
import { api } from '@/lib/api';
import { VALUE_TYPE, istTime, type Catalogue, type CompanyValue, type ValueType, type Visibility } from '@/lib/automation';
import { ErrorState, StateBox } from '../tasks/task-ui';

type Row = CompanyValue & { value: unknown; value_text: string; updated_at: string; updated_by_name: string | null; record_type_name: string | null; can_edit: boolean; used_in: string[] };
type Draft = Pick<CompanyValue, 'name' | 'type' | 'multiple' | 'visibility' | 'record_type_id'> & { id?: string; value: unknown; description: string };

const WHERE: Record<Exclude<Visibility, 'item'>, string> = {
  everywhere: 'Everywhere', crm: 'Leads, deals, quotes, invoices, contacts and companies', lead: 'Leads', deal: 'Deals', quote: 'Quotes', invoice: 'Invoices', contact: 'Contacts', company: 'Companies',
};
const whereOf = (r: Row) => (r.visibility === 'item' ? r.record_type_name ?? 'A record type' : WHERE[r.visibility]);

/**
 * The company's variables or constants (CRM-44, CRM-46): named values that rules and workflows read. A variable is also changed by the
 * rules “Edit variable” and “Math operations”; a constant only here.
 */
export function ValuesView({ kind, cat, onChanged }: { kind: 'variable' | 'constant'; cat: Catalogue | null; onChanged: () => void }) {
  const [data, setData] = useState<{ items: Row[]; limit: number } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [find, setFind] = useState('');
  const [editing, setEditing] = useState<Draft | null>(null);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);
  const many = kind === 'variable' ? 'variables' : 'constants';

  const load = useCallback(async () => {
    try {
      setData(await api<{ items: Row[]; limit: number }>('/automation/values'));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, []);
  useEffect(() => {
    // Loading the list from the API when the tab opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  if (error) return <ErrorState error={error} onRetry={() => void load()} what={many} />;
  if (!data) {
    return (
      <div role="status" aria-label={`Loading ${many}`} className="flex flex-col gap-2">
        <Skeleton className="h-9 w-64" />
        {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-10 w-full" />)}
      </div>
    );
  }

  const own = data.items.filter((r) => r.kind === kind);
  const word = find.trim().toLowerCase();
  const shown = own.filter((r) => !word || [r.name, r.description, r.value_text].some((x) => (x ?? '').toLowerCase().includes(word)));
  const full = data.items.length >= data.limit;
  const add = () => setEditing({ name: '', type: 'text', multiple: false, visibility: 'crm', record_type_id: null, value: '', description: '' });
  const remove = async (r: Row) => {
    if (!(await confirmAction(`Delete “${r.name}”?`))) return;
    try {
      await api(`/automation/values/${r.id}`, { method: 'DELETE' });
      setNotice({ text: `Deleted “${r.name}”.` });
      onChanged();
      await load();
    } catch (e) {
      setNotice({ text: e instanceof Error ? e.message : 'Could not delete', bad: true });
    }
  };

  return (
    <section aria-label={kind === 'variable' ? 'Variables' : 'Constants'} className="flex flex-col gap-3">
      <p className="text-base text-ink-500">
        {kind === 'variable'
          ? 'A variable is a value your rules and workflows can read and change, such as a running total. Change it here, or with the rules “Edit variable” and “Math operations”.'
          : 'A constant is a value used in many rules, such as a tax rate or who approves discounts. It changes only here: change it once, and every rule uses the new value.'}
      </p>
      {notice && <p role={notice.bad ? 'alert' : 'status'} className={cn('rounded-lg border p-3 text-base', notice.bad ? 'border-danger-line bg-danger-faint text-danger-strong' : 'border-line bg-surface-subtle')}>{notice.text}</p>}
      {full && <p role="status" className="rounded-lg border border-warning-line bg-warning-faint p-3 text-base text-warning-strong">Limit reached: a company can keep up to {data.limit} variables and constants. Delete one to add another.</p>}
      {own.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <input type="search" className={cn(fieldBase, 'w-64')} aria-label={`Find ${many}`} placeholder="Find by name, value or description" value={find} onChange={(e) => setFind(e.target.value)} />
          <Button variant="primary" disabled={full} onClick={add}>Add a {kind}</Button>
        </div>
      )}
      {!own.length ? (
        <StateBox title={`No ${many} yet`} action={<Button variant="primary" disabled={full} onClick={add}>Add a {kind}</Button>}>
          {kind === 'variable' ? 'Add one to count, total or remember something across your rules.' : 'Add one for a value you would otherwise type into rule after rule.'}
        </StateBox>
      ) : !shown.length ? (
        <StateBox title={`No ${many} match`} action={<Button onClick={() => setFind('')}>Clear the search</Button>}>Nothing has “{find}” in its name, value or description.</StateBox>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full text-left text-base">
            <thead className="bg-surface-subtle text-sm text-ink-500">
              <tr>{['Name', 'Value', 'Type', 'Can be used in', 'Changed', ''].map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h || <span className="sr-only">Actions</span>}</th>)}</tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} className="border-t border-line-subtle align-top">
                  <td className="px-3 py-2">
                    <span className="font-medium">{r.name}</span>
                    {r.description && <span className="block text-sm text-ink-500">{r.description}</span>}
                    <span className="block text-xs text-ink-500" title={r.used_in.join(', ')}>{r.used_in.length ? `Used in ${r.used_in.length} ${r.used_in.length === 1 ? 'place' : 'places'}` : 'Not used yet'}</span>
                  </td>
                  <td className="max-w-xs break-words px-3 py-2">{r.value_text || <span className="text-ink-500">Empty</span>}</td>
                  <td className="px-3 py-2">{VALUE_TYPE[r.type]}{r.multiple ? ', several' : ''}</td>
                  <td className="px-3 py-2">{whereOf(r)}</td>
                  <td className="px-3 py-2 text-sm text-ink-500">{istTime(r.updated_at)}{r.updated_by_name ? ` by ${r.updated_by_name}` : ''}</td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {r.can_edit ? (
                      <>
                        <Button size="sm" variant="ghost" aria-label={`Edit ${r.name}`} onClick={() => setEditing({ ...r, description: r.description ?? '' })}>Edit</Button>
                        <Button size="sm" variant="ghost" aria-label={`Delete ${r.name}`} onClick={() => void remove(r)}>Delete</Button>
                      </>
                    ) : (
                      <span className="text-sm text-ink-500">View only</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <ValueDialog
          kind={kind}
          draft={editing}
          cat={cat}
          onClose={() => setEditing(null)}
          onSaved={async (name) => {
            setEditing(null);
            setNotice({ text: `Saved “${name}”.` });
            onChanged();
            await load();
          }}
        />
      )}
    </section>
  );
}

function ValueDialog({ kind, draft, cat, onClose, onSaved }: { kind: 'variable' | 'constant'; draft: Draft; cat: Catalogue | null; onClose: () => void; onSaved: (name: string) => Promise<void> }) {
  const [d, setD] = useState(draft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // An unchanged value is not sent: a rule may have changed it since this was opened.
  const [touched, setTouched] = useState(false);
  const field = { ...valueField(d, cat?.people ?? []), label: 'Value' };
  const setValue = (value: unknown) => { setTouched(true); setD((x) => ({ ...x, value })); };
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const body = { name: d.name, description: d.description, ...(d.id && !touched ? {} : { value: d.value }), ...(d.id ? {} : { kind, type: d.type, multiple: d.multiple, visibility: d.visibility, record_type_id: d.record_type_id }) };
      await api(d.id ? `/automation/values/${d.id}` : '/automation/values', { method: d.id ? 'PUT' : 'POST', body });
      await onSaved(d.name.trim());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save');
      setBusy(false);
    }
  };
  return (
    <Modal title={d.id ? `Edit “${draft.name}”` : `Add a ${kind}`} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Labeled label="Name *"><input className={fieldClass} maxLength={100} value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} autoFocus /></Labeled>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Labeled label="Type">
            <select className={fieldClass} disabled={!!d.id} value={d.type} onChange={(e) => setD({ ...d, type: e.target.value as ValueType, value: '' })}>
              {Object.entries(VALUE_TYPE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Labeled>
          <Labeled label="Can be used in">
            <select className={fieldClass} disabled={!!d.id} value={d.visibility === 'item' ? d.record_type_id ?? '' : d.visibility} onChange={(e) => setD(e.target.value in WHERE ? { ...d, visibility: e.target.value as Visibility, record_type_id: null } : { ...d, visibility: 'item', record_type_id: e.target.value })}>
              {Object.entries(WHERE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              {!!cat?.record_types.length && <optgroup label="Your record types">{cat.record_types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>}
            </select>
          </Labeled>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={!!d.id} checked={d.multiple} onChange={(e) => setD({ ...d, multiple: e.target.checked, value: '' })} /> Holds several values</label>
        <p className="text-xs text-ink-500">{d.id ? 'The type, where it can be used and “several values” stay as they were made, because rules rely on them.' : 'These cannot be changed later, because rules rely on them.'}</p>
        <Captioned label={`Value${d.type === 'money' ? ' (₹)' : ''}`}>
          {d.multiple ? <ManyValues field={field} label="Value" value={d.value} onChange={setValue} /> : <ValueInput field={field} value={d.value} className="w-full" onChange={setValue} />}
        </Captioned>
        <Labeled label="Description"><textarea className="min-h-20 w-full rounded-md border border-line bg-surface px-3 py-2 text-base focus-visible:outline-none focus-visible:ring" maxLength={1000} value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} /></Labeled>
        {error && <p role="alert" className="text-base text-danger-text">{error}</p>}
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={busy || !d.name.trim()}>{busy ? 'Saving…' : 'Save'}</Button>
          <Button type="button" onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Modal>
  );
}
