'use client';

import { useState } from 'react';
import { X } from 'lucide-react';
import { Button, fieldClass, Labeled, Modal } from '@/components/ui';
import { activePeople, api, personById, type Person, type Stage } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';

export type RuleAction = 'assign' | 'observe' | 'notify' | 'subtask' | 'deadline';
export interface StageRule { id: string; stage_id: string; action: RuleAction; config: { user_id?: string; to?: 'creator' | 'responsible'; message?: string | null; title?: string; days?: number } }
const ACTIONS: Record<RuleAction, string> = { assign: 'Give the task to someone', observe: 'Add an observer', notify: 'Notify someone', subtask: 'Add a subtask', deadline: 'Set the deadline' };

export function ruleText(r: StageRule, people: Person[]): string {
  const c = r.config;
  const who = c.user_id ? personById(people, c.user_id)?.name ?? 'someone who has left' : '';
  if (r.action === 'assign') return `Give the task to ${who}`;
  if (r.action === 'observe') return `Add ${who} as an observer`;
  if (r.action === 'notify') return `Notify ${c.to ? `the ${c.to === 'creator' ? 'creator' : 'responsible person'}` : who}${c.message ? `: “${c.message}”` : ''}`;
  if (r.action === 'subtask') return `Add the subtask “${c.title}”${who ? ` for ${who}` : ''}`;
  return c.days === 0 ? 'Set the deadline to today' : `Set the deadline to ${c.days} working day${c.days === 1 ? '' : 's'} later`;
}

/** What happens when a card enters a column (TSK-21). */
export function StageRulesDialog({ projectId, columns, people, notice, act, onClose }: { projectId: string; columns: (Stage & { rules: StageRule[] })[]; people: Person[]; notice: string; act: (fn: () => Promise<unknown>) => Promise<boolean>; onClose: () => void }) {
  const [adding, setAdding] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const run = async (fn: () => Promise<unknown>) => { const ok = await act(fn); setFailed(!ok); return ok; };
  return (
    <Modal title="Stage automation" onClose={onClose} wide>
      <p className="text-base text-ink-700">Each rule runs once when a card enters the column.</p>
      {failed && notice && <p role="alert" className="text-sm text-danger-text">{notice}</p>}
      {columns.map((c) => (
        <section key={c.id} aria-label={c.name} className="rounded-md border border-line p-3">
          <div className="flex items-center justify-between gap-2"><h3 className="text-md font-semibold">{c.name}</h3>{adding !== c.id && <Button size="sm" onClick={() => setAdding(c.id)}>+ Rule</Button>}</div>
          {c.rules.length === 0 && adding !== c.id && <p className="text-sm text-ink-500">No rules.</p>}
          <ul className="flex flex-col">
            {c.rules.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2 py-1 text-base">
                <span className="min-w-0 break-words">{ruleText(r, people)}</span>
                <button type="button" aria-label={`Remove the rule: ${ruleText(r, people)}`} className="rounded p-1 text-ink-500 hover:bg-surface-muted" onClick={() => void run(() => api(`/projects/${projectId}/rules/${r.id}`, { method: 'DELETE' }))}><X size={14} aria-hidden /></button>
              </li>
            ))}
          </ul>
          {adding === c.id && <NewRule people={people} onCancel={() => setAdding(null)} onAdd={async (body) => { if (await run(() => api(`/projects/${projectId}/stages/${c.id}/rules`, { method: 'POST', body }))) setAdding(null); }} />}
        </section>
      ))}
    </Modal>
  );
}

function NewRule({ people, onAdd, onCancel }: { people: Person[]; onAdd: (body: { action: RuleAction; config: Record<string, unknown> }) => Promise<void>; onCancel: () => void }) {
  const [action, setAction] = useState<RuleAction>('assign');
  const [who, setWho] = useState('');
  const [text, setText] = useState('');
  const [days, setDays] = useState('1');
  const [busy, once] = useOnce();
  const config = () => {
    if (action === 'notify') return who === 'creator' || who === 'responsible' ? { to: who, message: text || null } : { user_id: who, message: text || null };
    if (action === 'subtask') return { title: text, user_id: who || null };
    return action === 'deadline' ? { days: Number(days) } : { user_id: who };
  };
  return (
    <form className="mt-2 grid grid-cols-1 gap-3 md:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void once(() => onAdd({ action, config: config() })); }}>
      <Labeled label="Do this">
        <select className={fieldClass} value={action} onChange={(e) => { setAction(e.target.value as RuleAction); setWho(''); setText(''); }}>
          {(Object.keys(ACTIONS) as RuleAction[]).map((a) => <option key={a} value={a}>{ACTIONS[a]}</option>)}
        </select>
      </Labeled>
      {action !== 'deadline' && (
        <Labeled label={action === 'subtask' ? 'Responsible for it' : 'Person'}>
          <select className={fieldClass} required={action !== 'subtask'} value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">{action === 'subtask' ? 'As on the task' : 'Choose…'}</option>
            {action === 'notify' && <><option value="responsible">The responsible person</option><option value="creator">The creator</option></>}
            {activePeople(people).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Labeled>
      )}
      {action === 'deadline' && <Labeled label="Working days from then"><input type="number" required min={0} max={365} className={fieldClass} value={days} onChange={(e) => setDays(e.target.value)} /></Labeled>}
      {(action === 'subtask' || action === 'notify') && <Labeled label={action === 'subtask' ? 'Title of the subtask' : 'Message (optional)'} className="md:col-span-2"><input className={fieldClass} required={action === 'subtask'} maxLength={action === 'subtask' ? 500 : 200} value={text} onChange={(e) => setText(e.target.value)} /></Labeled>}
      <div className="flex gap-2 md:col-span-2"><Button type="submit" size="sm" variant="primary" loading={busy}>Add rule</Button><Button size="sm" onClick={onCancel}>Cancel</Button></div>
    </form>
  );
}
