'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button, Labeled, Modal, Skeleton, StatusChip, confirmAction, fieldBase, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { istTime } from '@/lib/automation';
import { ErrorState, StateBox } from '../tasks/task-ui';
import { StepLog, type LogLine } from './test-mode';

interface Log { id: string; name: string; pipeline_name: string; errors: number; created_at: string; created_by_name: string | null; deal_id: string; deal_name: string | null; seen: boolean }

/** The logs of test mode (CRM-44): every test run with its steps and errors, to open again, rename or delete. */
export function TestLogsView() {
  const [data, setData] = useState<{ items: Log[]; kept: number } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [find, setFind] = useState('');
  const [opened, setOpened] = useState<Log | null>(null);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<{ items: Log[]; kept: number }>('/automation/test-logs'));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, []);
  useEffect(() => {
    // Loading the logs from the API when the tab opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  if (error) return <ErrorState error={error} onRetry={() => void load()} what="test logs" />;
  if (!data) return <div role="status" aria-label="Loading test logs" className="flex flex-col gap-2">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>;
  if (!data.items.length) {
    return (
      <StateBox title="No test logs yet" action={<Link className="text-primary hover:underline" href="/automation?entity=deal">Go to deal rules</Link>}>
        Open a pipeline under Deal rules and choose “Test mode”. Each test run is kept here with every step.
      </StateBox>
    );
  }
  const word = find.trim().toLowerCase();
  const shown = data.items.filter((l) => !word || [l.name, l.deal_name, l.pipeline_name, l.created_by_name].some((x) => (x ?? '').toLowerCase().includes(word)));
  const remove = async (l: Log) => {
    if (!(await confirmAction(`Delete the log “${l.name}”?`))) return;
    try {
      await api(`/automation/test-logs/${l.id}`, { method: 'DELETE' });
      setNotice({ text: `Deleted “${l.name}”.` });
      await load();
    } catch (e) {
      setNotice({ text: e instanceof Error ? e.message : 'Could not delete', bad: true });
    }
  };
  return (
    <section aria-label="Test logs" className="flex flex-col gap-3">
      <p className="text-base text-ink-500">What each test run said. A test changes nothing on the deal. The latest {data.kept} are kept.</p>
      {notice && <p role={notice.bad ? 'alert' : 'status'} className={cn('text-base', notice.bad && 'text-danger-text')}>{notice.text}</p>}
      <input type="search" className={cn(fieldBase, 'w-64')} aria-label="Find test logs" placeholder="Find by name, deal or person" value={find} onChange={(e) => setFind(e.target.value)} />
      {!shown.length ? (
        <StateBox title="No test logs match" action={<Button onClick={() => setFind('')}>Clear the search</Button>}>Nothing matches “{find}”.</StateBox>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full text-left text-base">
            <thead className="bg-surface-subtle text-sm text-ink-500">
              <tr>{['Name', 'Result', 'Deal', 'Pipeline', 'Run', ''].map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h || <span className="sr-only">Actions</span>}</th>)}</tr>
            </thead>
            <tbody>
              {shown.map((l) => (
                <tr key={l.id} className="border-t border-line-subtle">
                  <td className="px-3 py-2"><button type="button" className="text-left font-medium text-primary hover:underline" onClick={() => setOpened(l)}>{l.name}</button></td>
                  <td className="px-3 py-2"><StatusChip tone={l.errors ? 'danger' : 'success'}>{l.errors ? `${l.errors} ${l.errors === 1 ? 'error' : 'errors'}` : 'No errors'}</StatusChip></td>
                  <td className="px-3 py-2">{l.deal_name ?? <span className="text-ink-500">You cannot see this deal</span>}</td>
                  <td className="px-3 py-2">{l.pipeline_name}</td>
                  <td className="px-3 py-2 text-sm text-ink-500">{istTime(l.created_at)}{l.created_by_name ? ` by ${l.created_by_name}` : ''}</td>
                  <td className="px-3 py-2"><Button size="sm" variant="ghost" aria-label={`Delete ${l.name}`} onClick={() => void remove(l)}>Delete</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {opened && <LogDialog log={opened} onClose={() => setOpened(null)} onRenamed={() => void load()} />}
    </section>
  );
}

function LogDialog({ log, onClose, onRenamed }: { log: Log; onClose: () => void; onRenamed: () => void }) {
  const [full, setFull] = useState<(Log & { steps: LogLine[] }) | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<Log & { steps: LogLine[] }>(`/automation/test-logs/${log.id}`).then(setFull).catch((e) => setError(e instanceof Error ? e.message : 'Could not open the log'));
  }, [log.id]);
  return (
    <Modal title={log.name} onClose={onClose} wide>
      <RenameLog id={log.id} name={log.name} onRenamed={onRenamed} />
      <p className="text-sm text-ink-500">{log.pipeline_name} · {istTime(log.created_at)}{log.created_by_name ? ` · by ${log.created_by_name}` : ''}{log.deal_name ? ` · ${log.deal_name}` : ''}</p>
      {error ? <p role="alert" className="text-base text-danger-text">{error}</p>
        : !full ? <p role="status" className="text-base text-ink-500">Loading the log…</p>
        : !full.seen ? <p className="text-base text-ink-500">You don&apos;t have access to the deal this was tested on, so its steps are not shown.</p>
        : <StepLog lines={full.steps} />}
    </Modal>
  );
}

export function RenameLog({ id, name: was, onRenamed }: { id: string; name: string; onRenamed?: () => void }) {
  const [name, setName] = useState(was);
  const [saved, setSaved] = useState(was);
  const [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);
  const save = async () => {
    try {
      await api(`/automation/test-logs/${id}`, { method: 'PUT', body: { name } });
      setSaved(name);
      setSaid({ text: 'Renamed.' });
      onRenamed?.();
    } catch (e) {
      setSaid({ text: e instanceof Error ? e.message : 'Could not rename', bad: true });
    }
  };
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <Labeled label="Log name" className="min-w-0 flex-1"><input className={fieldClass} maxLength={200} value={name} onChange={(e) => { setName(e.target.value); setSaid(null); }} /></Labeled>
      <Button type="submit" disabled={!name.trim() || name === saved}>Rename</Button>
      {said && <span role={said.bad ? 'alert' : 'status'} className={cn('self-center text-sm', said.bad ? 'text-danger-text' : 'text-ink-500')}>{said.text}</span>}
    </form>
  );
}
