'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { BoardSettings, CardFields, useCardSetup, type CardSetup } from '@/components/crm/BoardFields';
import { MoveSelect } from '@/components/crm/MoveSelect';
import { StageDot } from '@/components/crm/StageColor';
import { Button, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { formatDay, rupees } from '@/lib/deals';
import type { DocumentStage, InvoiceSummary } from '@/lib/invoices';
import type { Person } from '@/lib/tasks';
import { ErrorState, StateBox } from '../tasks/task-ui';

type BoardStage = DocumentStage & { total: number; value: number; invoices: InvoiceSummary[] };
type ListPage = { invoices: InvoiceSummary[]; total: number };

/** Moving an invoice to a lost stage cancels it for good, so it is asked first, as the Cancel button does. Any other move goes ahead. */
export async function confirmCancelStage(kind: 'quote' | 'invoice', stage: DocumentStage | undefined): Promise<boolean> {
  if (kind !== 'invoice' || stage?.semantic !== 'lost') return true;
  return !!(await confirmAction('Cancel this invoice? Its number stays used so the series has no gaps.'));
}

/** The page sizes: a column loads this many cards, and "Show more" adds this many again. */
const FIRST = 25;
const MORE = 25;

function Card({ i, kind, onOpen, draggable, extra, cards, people = [] }: { i: InvoiceSummary; kind: 'quote' | 'invoice'; onOpen: (id: string) => void; draggable?: boolean; extra?: React.ReactNode; cards?: CardSetup | null; people?: Person[] }) {
  const due = i.total_in_paise - i.paid_amount_in_paise;
  return (
    <article
      data-card={i.id}
      draggable={draggable}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', i.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      className={cn('flex flex-col gap-1 rounded-lg border border-line bg-surface p-3 text-sm', draggable && 'cursor-grab')}
    >
      <button type="button" onClick={() => onOpen(i.id)} className="w-fit text-left text-md font-semibold text-ink hover:underline">
        {i.invoice_number}
        {i.focus_at && <span className="ml-1 rounded-sm bg-info-subtle px-1 text-xs font-normal text-info-strong">needs attention</span>}
      </button>
      {cards ? <CardFields setup={cards} record={i} people={people} /> : (
        <>
          <p className="text-ink-500">{i.bill_to_name ?? 'No customer yet'}</p>
          <div className="flex items-center justify-between">
            <span className="font-semibold">{rupees(i.total_in_paise)}</span>
            {i.due_date && <span className="text-ink-500">{kind === 'quote' ? 'Valid until' : 'Due'} {formatDay(i.due_date)}</span>}
          </div>
          {kind === 'invoice' && i.paid_amount_in_paise > 0 && i.payment_status !== 'paid' && <p className="text-xs text-warning-strong">Part paid, {rupees(due)} due</p>}
        </>
      )}
      {extra}
    </article>
  );
}

/**
 * The board of quotes or invoices (CRM-39): one column per stage with its number of documents and their total in ₹. Drag a card to another
 * column, or use its "Move to" list, to change its stage; the server applies the same rules as the status (a paid invoice stays paid, a cancelled
 * one keeps its number) and the card says why when it refuses. Each column loads a page and "Show more" loads the next.
 */
export function InvoiceBoard({
  kind,
  query,
  version,
  canMove,
  onOpen,
  onNotice,
  onChanged,
  people,
  onNew,
}: {
  kind: 'quote' | 'invoice';
  /** For the owner's name on the cards. */
  people: Person[];
  /** Opens the full form: a new quote or invoice needs a customer and items, and always starts in the first stage. */
  onNew?: () => void;
  /** The list's filters without sort or paging. */
  query: string;
  /** Changes whenever the list reloads, so the board follows it. */
  version: unknown;
  canMove: boolean;
  onOpen: (id: string) => void;
  onNotice: (ok: boolean, text: string) => void;
  onChanged: () => void;
}) {
  const [cols, setCols] = useState<BoardStage[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [over, setOver] = useState<string | null>(null);
  // How many cards a column has shown, so a refresh keeps what "Show more" opened.
  const shown = useRef(FIRST);
  const rows = useMemo(() => (cols ?? []).flatMap((c) => c.invoices), [cols]);
  const cards = useCardSetup(kind, rows);

  const load = useCallback(async () => {
    try {
      const r = await api<{ stages: BoardStage[] }>(`/invoices/board?${query}&take=${shown.current}`);
      setCols(r.stages);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [query]);
  useEffect(() => {
    // Loading the columns when the filters change or the list reloads is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, version]);

  const more = async (s: BoardStage) => {
    try {
      const next = await api<ListPage>(`/invoices/list?${query}&stage=${encodeURIComponent(s.code)}&take=${MORE}&skip=${s.invoices.length}`);
      setCols((c) => c && c.map((x) => (x.id === s.id ? { ...x, total: next.total, invoices: [...x.invoices, ...next.invoices] } : x)));
      shown.current = Math.max(shown.current, s.invoices.length + next.invoices.length);
    } catch (err) {
      onNotice(false, err instanceof Error ? err.message : 'Could not load more');
    }
  };

  const move = async (i: InvoiceSummary, stage: BoardStage) => {
    if (i.stage_id === stage.id || !(await confirmCancelStage(kind, stage))) return;
    try {
      await api(`/invoices/${i.id}/stage`, { method: 'PUT', body: { stage_id: stage.id } });
      onNotice(true, `${i.invoice_number} moved to ${stage.name}.`);
      onChanged();
      await load();
    } catch (err) {
      onNotice(false, err instanceof Error ? err.message : 'Could not move it');
    }
  };

  if (error) return <ErrorState error={error} what={kind === 'quote' ? 'the quotes board' : 'the invoices board'} onRetry={() => void load()} />;
  if (!cols) return <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading the board…</div>;
  if (cols.every((c) => c.total === 0)) {
    return <StateBox title="Nothing matches">No {kind === 'quote' ? 'quotes' : 'invoices'} match these filters. Try another search or filter.</StateBox>;
  }
  const find = (id: string) => cols.flatMap((c) => c.invoices).find((x) => x.id === id);
  return (
    <div className="flex flex-col gap-2">
    <div className="flex justify-end"><BoardSettings entity={kind} /></div>
    <div className="flex gap-3 overflow-x-auto pb-2" aria-label={kind === 'quote' ? 'Quotes by stage' : 'Invoices by stage'}>
      {cols.map((s) => (
        <section
          key={s.id}
          aria-label={`${s.name} stage`}
          onDragOver={(e) => {
            if (!canMove) return;
            e.preventDefault();
            setOver(s.id);
          }}
          onDragLeave={() => setOver((o) => (o === s.id ? null : o))}
          onDrop={(e) => {
            e.preventDefault();
            setOver(null);
            const card = find(e.dataTransfer.getData('text/plain'));
            if (card && canMove) void move(card, s);
          }}
          className={cn('flex w-64 shrink-0 flex-col gap-2 self-start rounded-lg bg-surface-subtle p-2', over === s.id && 'ring')}
        >
          <div className="px-1">
            <h2 className="flex items-center gap-2 text-md font-semibold">
              <StageDot color={s.color} />
              {s.name}
            </h2>
            <p className="text-xs text-ink-500">
              {s.total.toLocaleString('en-IN')} · {rupees(s.value)}
            </p>
          </div>
          {onNew && s.code === 'draft' && (
            <Button size="sm" className="w-full justify-center" leadingIcon={<Plus size={14} />} onClick={onNew}>
              {kind === 'quote' ? 'New quote' : 'New invoice'}
            </Button>
          )}
          {s.invoices.length === 0 && <p className="px-1 py-2 text-sm text-ink-500">Nothing here.</p>}
          {s.invoices.map((i) => {
            const mine = canMove && !!i.can_edit;
            return (
              <div key={i.id} className="group flex flex-col gap-1">
                <Card
                  i={i}
                  kind={kind}
                  onOpen={onOpen}
                  cards={cards}
                  people={people}
                  draggable={mine}
                  extra={
                    mine && (
                      <div className="hidden items-center gap-2 text-xs text-ink-500 group-focus-within:flex group-hover:flex">
                        Move to
                        <MoveSelect label={`Move ${i.invoice_number} to`} cardId={i.id} className="h-7 flex-1 rounded-md border border-line bg-surface px-1 text-xs" value={i.stage_id ?? ''} onMove={(to) => { const t = cols.find((x) => x.id === to); return t && move(i, t); }}>
                          {cols.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        </MoveSelect>
                      </div>
                    )
                  }
                />
              </div>
            );
          })}
          {s.invoices.length < s.total && (
            <Button size="sm" onClick={() => void more(s)}>
              Show more ({(s.total - s.invoices.length).toLocaleString('en-IN')} left)
            </Button>
          )}
        </section>
      ))}
    </div>
    </div>
  );
}

type Bucket = 'overdue' | 'today' | 'this_week' | 'next_week' | 'later' | 'none';
const BUCKETS: { id: Bucket; label: string }[] = [
  { id: 'overdue', label: 'Overdue' },
  { id: 'today', label: 'Today' },
  { id: 'this_week', label: 'This week' },
  { id: 'next_week', label: 'Next week' },
  { id: 'later', label: 'Later' },
  { id: 'none', label: 'No date' },
];
type Column = { total: number; value: number; invoices: InvoiceSummary[] };

/**
 * The deadline view (CRM-39): documents still in work by when they fall due, in India time, weeks Monday to Sunday: an invoice by its due date,
 * a quote by its valid-until date. Paid, accepted, rejected and cancelled documents are not in it. The date is changed on the document itself.
 */
export function InvoiceDeadlines({
  kind,
  query,
  version,
  onOpen,
  onNotice,
}: {
  kind: 'quote' | 'invoice';
  query: string;
  version: unknown;
  onOpen: (id: string) => void;
  onNotice: (ok: boolean, text: string) => void;
}) {
  const [cols, setCols] = useState<Record<Bucket, Column> | null>(null);
  const [error, setError] = useState<unknown>(null);
  const shown = useRef(FIRST);

  const load = useCallback(async () => {
    try {
      const r = await api<{ columns: Record<Bucket, Column> }>(`/invoices/deadlines?${query}&take=${shown.current}`);
      setCols(r.columns);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [query]);
  useEffect(() => {
    // Loading the columns when the filters change or the list reloads is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, version]);

  const more = async (b: Bucket) => {
    const have = cols?.[b].invoices.length ?? 0;
    try {
      const next = await api<ListPage>(`/invoices/list?${query}&bucket=${b}&sort=due&dir=asc&take=${MORE}&skip=${have}`);
      setCols((c) => (c ? { ...c, [b]: { ...c[b], total: next.total, invoices: [...c[b].invoices, ...next.invoices] } } : c));
      shown.current = Math.max(shown.current, have + next.invoices.length);
    } catch (err) {
      onNotice(false, err instanceof Error ? err.message : 'Could not load more');
    }
  };

  if (error) return <ErrorState error={error} what="deadlines" onRetry={() => void load()} />;
  if (!cols) return <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading deadlines…</div>;
  if (BUCKETS.every((b) => cols[b.id].total === 0)) {
    return <StateBox title="Nothing is waiting">No {kind === 'quote' ? 'quotes' : 'invoices'} still in work match these filters.</StateBox>;
  }
  return (
    <div className="flex gap-3 overflow-x-auto pb-2" aria-label={kind === 'quote' ? 'Quotes by valid-until date' : 'Invoices by due date'}>
      {BUCKETS.map((b) => {
        const col = cols[b.id];
        return (
          <section key={b.id} aria-label={b.label} className="flex w-64 shrink-0 flex-col gap-2 self-start rounded-lg border border-line bg-surface-subtle p-2">
            <header className="px-1">
              <h2 className={cn('text-md font-semibold', b.id === 'overdue' && col.total > 0 && 'text-danger-text')}>{b.label}</h2>
              <p className="text-xs text-ink-500">
                {col.total.toLocaleString('en-IN')} · {rupees(col.value)}
                {kind === 'invoice' ? ' due' : ''}
              </p>
            </header>
            {col.invoices.length === 0 && <p className="px-1 py-2 text-sm text-ink-500">Nothing here.</p>}
            {col.invoices.map((i) => (
              <Card key={i.id} i={i} kind={kind} onOpen={onOpen} extra={i.stage_name && <span className="w-fit rounded-sm bg-surface-subtle px-1 text-xs text-ink-700">{i.stage_name}</span>} />
            ))}
            {col.invoices.length < col.total && (
              <Button size="sm" onClick={() => void more(b.id)}>
                Show more ({(col.total - col.invoices.length).toLocaleString('en-IN')} left)
              </Button>
            )}
          </section>
        );
      })}
    </div>
  );
}
