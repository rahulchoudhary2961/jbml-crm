'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, StatusChip } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { isAdmin, useMe } from '@/lib/session';
import { activePeople, personById, type Person } from '@/lib/tasks';
import { ErrorState, StateBox } from '../../tasks/task-ui';

interface Rule {
  id: string;
  name: string;
  rule_type: 'source' | 'round_robin' | 'fixed_user';
  source_match: string | null;
  assigned_to_user_id: string | null;
  round_robin_pool: string | null;
  priority: number;
  is_active: boolean;
}

const field = 'h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';
const TYPE_LABEL = { source: 'By lead source', round_robin: 'Take turns (round-robin)', fixed_user: 'Always the same person' };

/** Assignment rules: who gets each new lead (CRM-04). */
export function RulesView() {
  const me = useMe();
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [form, setForm] = useState({ name: '', rule_type: 'round_robin' as Rule['rule_type'], source_match: '', assigned_to_user_id: '', pool: [] as string[], priority: 0 });

  const load = useCallback(async () => {
    try {
      setRules(await api<Rule[]>('/assignment-rules'));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);
  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    api<{ people: Person[] }>('/people').then((d) => setPeople(d.people)).catch(() => {});
  }, [load]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      setNotice({ ok: true, text: ok });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Something went wrong' });
    }
    await load();
  };

  const create = (e: React.FormEvent) => {
    e.preventDefault();
    void act(
      () =>
        api('/assignment-rules', {
          method: 'POST',
          body: {
            name: form.name,
            rule_type: form.rule_type,
            source_match: form.rule_type === 'source' ? form.source_match : undefined,
            assigned_to_user_id: form.rule_type === 'round_robin' ? undefined : form.assigned_to_user_id,
            round_robin_pool: form.rule_type === 'round_robin' ? form.pool : undefined,
            priority: Number(form.priority) || 0,
          },
        }).then(() => setForm({ ...form, name: '', source_match: '', pool: [] })),
      'Rule added. New leads follow it from now on.',
    );
  };

  if (error) return <div className="mx-auto max-w-design"><ErrorState error={error} what="rules" onRetry={() => void load()} /></div>;
  if (!rules) return <div role="status" className="mx-auto max-w-design rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading rules…</div>;
  const admin = isAdmin(me);
  const describe = (r: Rule) =>
    r.rule_type === 'round_robin'
      ? `Takes turns between ${(r.round_robin_pool ?? '').split(',').map((id) => personById(people, id.trim())?.name ?? 'someone').join(', ')}`
      : r.rule_type === 'source'
        ? `Leads from “${r.source_match}” go to ${personById(people, r.assigned_to_user_id)?.name ?? 'someone'}`
        : `Every lead goes to ${personById(people, r.assigned_to_user_id)?.name ?? 'someone'}`;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Lead assignment</h1>
          <p className="text-base text-ink-500">New leads without an owner get one at once. Rules are checked from the highest priority down; the first that fits wins.</p>
        </div>
        {admin && rules.length > 0 && (
          <Button onClick={() => void act(async () => {
            const r = await api<{ assigned: number }>('/assignment-rules/apply-unassigned', { method: 'POST' });
            setNotice({ ok: true, text: `${r.assigned} unassigned lead${r.assigned === 1 ? '' : 's'} given an owner.` });
          }, '')}>
            Assign existing unassigned leads
          </Button>
        )}
      </div>
      {notice?.text && (
        <p role={notice.ok ? 'status' : 'alert'} className={cn('rounded-lg border p-3 text-base', notice.ok ? 'border-success-line bg-success-subtle' : 'border-danger-line bg-danger-faint text-danger-strong')}>
          {notice.text}
        </p>
      )}

      {rules.length === 0 ? (
        <StateBox title="No rules yet">Without rules, new leads stay unassigned until someone picks an owner.</StateBox>
      ) : (
        <ul className="flex flex-col gap-2">
          {rules.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface p-3">
              <div>
                <p className="font-medium">
                  {r.name} <span className="text-sm font-normal text-ink-500">· priority {r.priority}</span>
                </p>
                <p className="text-sm text-ink-500">{describe(r)}</p>
              </div>
              <span className="flex items-center gap-2">
                <StatusChip tone="success">On</StatusChip>
                {admin && (
                  <Button size="sm" onClick={() => confirm(`Delete the rule “${r.name}”?`) && void act(() => api(`/assignment-rules/${r.id}`, { method: 'DELETE' }), 'Rule deleted.')}>
                    Delete
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}

      {admin ? (
        <form onSubmit={create} className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4">
          <h2 className="text-md font-semibold">Add a rule</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <label className="flex flex-col gap-1">
              <span className="text-sm font-medium text-ink-700">Name</span>
              <input required className={field} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Website leads to Neha" />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-sm font-medium text-ink-700">How</span>
              <select className={field} value={form.rule_type} onChange={(e) => setForm({ ...form, rule_type: e.target.value as Rule['rule_type'] })}>
                {Object.entries(TYPE_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-sm font-medium text-ink-700">Priority (higher first)</span>
              <input type="number" className={field} value={form.priority} onChange={(e) => setForm({ ...form, priority: Number(e.target.value) })} />
            </label>
            {form.rule_type === 'source' && (
              <label className="flex flex-col gap-1">
                <span className="text-sm font-medium text-ink-700">Lead source</span>
                <input required className={field} value={form.source_match} onChange={(e) => setForm({ ...form, source_match: e.target.value })} placeholder="Website" list="rule-sources" />
                <datalist id="rule-sources">
                  {['Website', 'Web form', 'WhatsApp', 'Referral', 'IndiaMART', 'Trade fair', 'Excel import'].map((s) => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
              </label>
            )}
            {form.rule_type !== 'round_robin' && (
              <label className="flex flex-col gap-1">
                <span className="text-sm font-medium text-ink-700">Give the lead to</span>
                <select required className={field} value={form.assigned_to_user_id} onChange={(e) => setForm({ ...form, assigned_to_user_id: e.target.value })}>
                  <option value="">Choose…</option>
                  {activePeople(people).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {form.rule_type === 'round_robin' && (
            <fieldset className="flex flex-wrap gap-2">
              <legend className="mb-1 text-sm font-medium text-ink-700">Take turns between</legend>
              {activePeople(people).map((p) => (
                <label key={p.id} className="inline-flex items-center gap-2 rounded-full border border-line px-2 py-1 text-sm">
                  <input
                    type="checkbox"
                    checked={form.pool.includes(p.id)}
                    onChange={() => setForm({ ...form, pool: form.pool.includes(p.id) ? form.pool.filter((x) => x !== p.id) : [...form.pool, p.id] })}
                  />
                  {p.name}
                </label>
              ))}
            </fieldset>
          )}
          <div>
            <Button type="submit" variant="primary">
              Add rule
            </Button>
          </div>
        </form>
      ) : (
        <StateBox title="Only the owner and admins can change these rules" />
      )}
    </div>
  );
}
