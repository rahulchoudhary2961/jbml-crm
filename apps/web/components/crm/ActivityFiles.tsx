'use client';

import { useEffect, useId, useRef, useState, type DragEvent } from 'react';
import { Paperclip, X } from 'lucide-react';
import { Button, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { droppedFiles, fileSize, MAX_ACTIVITY_FILES, removeActivityFile, runJobs, saveActivityFile, sendJob, sortFiles, type ActivityFile, type FileJob } from '@/lib/activities';
import { formatDateTime, personById, type Person } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';

const keyOf = (f: File) => `${f.name}-${f.size}-${f.lastModified}`;
const reason = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong. Try again.');
const CROSS = 'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-ink-500 hover:bg-surface-muted hover:text-ink disabled:cursor-not-allowed disabled:opacity-50';

/** Opens the browser's own window for choosing files. `about` names the activity for people who only hear the button. */
function AttachButton({ onPick, disabled, about }: { onPick: (files: File[]) => void; disabled?: boolean; about?: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button size="sm" disabled={disabled} leadingIcon={<Paperclip size={14} />} aria-label={about ? `Attach files to ${about}` : undefined} onClick={() => input.current?.click()}>
        Attach files
      </Button>
      {/* Emptied first, so the same file can be chosen again after it was corrected. */}
      <input ref={input} type="file" multiple hidden onClick={(e) => { e.currentTarget.value = ''; }} onChange={(e) => onPick([...(e.target.files ?? [])])} />
    </>
  );
}

/** Files can also be dropped on an element, next to choosing them with the button. `over` is true while they are held above it. */
function useFileDrop(onFiles: (files: File[], problems: string[]) => void, enabled: boolean) {
  const [over, setOver] = useState(false);
  const holding = (e: DragEvent) => enabled && e.dataTransfer.types.includes('Files');
  return {
    over: over && enabled,
    zone: {
      onDragOver: (e: DragEvent) => {
        if (!holding(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setOver(true);
      },
      onDragLeave: (e: DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      },
      onDrop: (e: DragEvent) => {
        if (!holding(e)) return;
        e.preventDefault();
        setOver(false);
        const d = droppedFiles(e.dataTransfer);
        onFiles(d.files, d.problems);
      },
    },
  };
}

/** A file dropped beside its place would open in this tab, and whatever is typed here would be lost. While this is on, such a drop does nothing. */
export function useStrayDropGuard(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const stop = (e: globalThis.DragEvent) => {
      if (e.defaultPrevented || !e.dataTransfer?.types.includes('Files') || (e.target as Element | null)?.closest?.('input[type=file]')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'none';
    };
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
    };
  }, [enabled]);
}

/** Files that were not added or not removed, each with its reason. The cross gives one up. */
export function FailedFiles({ jobs, onForget, disabled }: { jobs: FileJob[]; onForget: (job: FileJob) => void; disabled?: boolean }) {
  return (
    <ul className="flex flex-col gap-1">
      {jobs.map((j) => (
        <li key={j.key} className="flex items-start gap-2 rounded border border-danger-line bg-danger-faint py-1 pl-2 pr-1 text-sm">
          <span className="min-w-0 flex-1 break-words py-0.5">
            <span className="font-medium">{j.name}</span> <span className="text-danger-text">was not {j.what}. {j.problem}</span>
          </span>
          <button type="button" aria-label={`Dismiss the message about ${j.name}`} title="Dismiss" disabled={disabled} className={CROSS} onClick={() => onForget(j)}>
            <X size={14} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * What an activity's card needs to hold files (CRM-31): the list, the button for more, and the card itself as a place to drop them on. A file
 * that does not get through stays on the card with the reason, to be sent again or given up.
 */
export function useCardFiles(activity: { id: string; subject: string; files: ActivityFile[] }, { people, canEdit, onChanged }: { people: Person[]; canEdit: boolean; onChanged: (msg: string) => void }) {
  const card = useRef<HTMLLIElement>(null);
  const [failed, setFailed] = useState<FileJob[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [progress, setProgress] = useState('');
  const [saving, setSaving] = useState<string | null>(null);
  const [busy, once] = useOnce();
  const full = activity.files.length >= MAX_ACTIVITY_FILES;

  const send = (jobs: FileJob[]) =>
    once(async () => {
      setFailed((f) => f.filter((x) => !jobs.includes(x)));
      const bad = await runJobs(jobs, (n) => setProgress(jobs.length === 1 ? `Sending “${jobs[0].name}”…` : `Sending file ${n} of ${jobs.length}…`));
      setProgress('');
      setFailed((f) => [...f, ...bad]);
      const sent = jobs.length - bad.length;
      if (sent) onChanged(sent === 1 ? 'File added.' : `${sent} files added.`);
    });
  const pick = (chosen: File[], said: string[] = []) => {
    const { good, problems: refused } = sortFiles(chosen, activity.files.length);
    setProblems([...said, ...refused]);
    if (good.length) void send(good.map((f) => sendJob(activity.id, f)));
  };
  const save = async (f: ActivityFile) => {
    setProblems([]);
    setSaving(f.id);
    await saveActivityFile(activity.id, f).catch((err) => setProblems([`${f.name}: ${reason(err)}`]));
    setSaving(null);
  };
  const remove = async (f: ActivityFile) => {
    if (!(await confirmAction(`Remove this file? “${f.name}” is deleted for good.`))) return;
    await once(async () => {
      setProblems([]);
      try {
        await removeActivityFile(activity.id, f);
        // Its cross is about to go, so the keyboard goes on from the card.
        card.current?.focus();
        onChanged(`Removed “${f.name}”.`);
      } catch (err) {
        setProblems([`${f.name}: ${reason(err)}`]);
      }
    });
  };
  const { over, zone } = useFileDrop(pick, canEdit && !busy);

  return {
    /** For the card's own element: it takes dropped files, and shows when it would. */
    card: { ref: card, tabIndex: -1, ...zone },
    over,
    attach: !canEdit ? null : full ? (
      <span className="text-xs text-ink-500">{MAX_ACTIVITY_FILES} files, the most it can hold</span>
    ) : (
      <AttachButton onPick={pick} disabled={busy} about={activity.subject} />
    ),
    list: (
      <>
        {activity.files.length > 0 && (
          <ul aria-label={`Files of ${activity.subject}`} className="flex flex-wrap gap-1">
            {activity.files.map((f) => (
              <li key={f.id} className="flex max-w-full items-center gap-1 rounded border border-line bg-surface pl-2 pr-1 text-sm text-ink">
                <button
                  type="button"
                  disabled={saving !== null}
                  title={`${f.name}\nAdded ${formatDateTime(f.added_at)} by ${personById(people, f.added_by)?.name ?? 'someone'}. Click to download.`}
                  className="flex h-6 min-w-0 items-center gap-1 text-primary hover:underline disabled:cursor-wait"
                  onClick={() => void save(f)}
                >
                  <Paperclip size={12} aria-hidden="true" className="shrink-0" />
                  <span className="truncate">{f.name}</span>
                </button>
                <span className={cn('shrink-0 text-xs text-ink-500', !canEdit && 'pr-1')}>{saving === f.id ? 'Downloading…' : fileSize(f.size)}</span>
                {canEdit && (
                  <button type="button" aria-label={`Remove ${f.name}`} title="Remove" disabled={busy} className={CROSS} onClick={() => void remove(f)}>
                    <X size={14} aria-hidden="true" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {progress && <p role="status" className="text-sm text-ink-500">{progress}</p>}
        {problems.length > 0 && (
          <div role="alert" className="flex flex-col gap-1 text-sm text-danger-text">
            {problems.map((p) => <p key={p} className="break-words">{p}</p>)}
          </div>
        )}
        {failed.length > 0 && (
          <div role="alert" className="flex flex-col gap-1">
            <FailedFiles jobs={failed} disabled={busy} onForget={(j) => setFailed((f) => f.filter((x) => x !== j))} />
            <Button size="sm" className="self-start" disabled={busy} onClick={() => void send(failed)}>Try again</Button>
          </div>
        )}
      </>
    ),
  };
}

/**
 * The files part of the activity form: the files the activity holds already, the ones chosen now, and both ways to choose more. Nothing is sent
 * or removed until the form is saved.
 */
export function FormFiles({ kept, chosen, onKept, onChosen, disabled }: { kept: ActivityFile[]; chosen: File[]; onKept: (files: ActivityFile[]) => void; onChosen: (files: File[]) => void; disabled: boolean }) {
  const label = useId();
  const box = useRef<HTMLDivElement>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const count = kept.length + chosen.length;
  const full = count >= MAX_ACTIVITY_FILES;
  const pick = (files: File[], said: string[] = []) => {
    // A file chosen twice is there already.
    const seen = new Set(chosen.map(keyOf));
    const fresh = files.filter((f) => !seen.has(keyOf(f)) && seen.add(keyOf(f)));
    const { good, problems: refused } = sortFiles(fresh, count);
    setProblems([...said, ...refused]);
    if (good.length) onChosen([...chosen, ...good]);
  };
  const { over, zone } = useFileDrop(pick, !disabled);
  const row = (key: string, name: string, size: number, drop: () => void) => (
    <li key={key} className="flex items-center gap-2 text-sm">
      <Paperclip size={12} aria-hidden="true" className="shrink-0 text-ink-500" />
      <span className="min-w-0 truncate" title={name}>{name}</span>
      <span className="shrink-0 text-xs text-ink-500">{fileSize(size)}</span>
      <button
        type="button"
        aria-label={`Remove ${name}`}
        title="Remove"
        disabled={disabled}
        className={CROSS}
        onClick={() => {
          drop();
          setProblems([]);
          // The cross goes with its row, so the keyboard goes on from the box.
          box.current?.focus();
        }}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </li>
  );
  return (
    <div className="flex flex-col gap-1">
      <span id={label} className="text-sm font-medium text-ink-700">Files</span>
      <div
        ref={box}
        role="group"
        tabIndex={-1}
        aria-labelledby={label}
        {...zone}
        className={cn('flex flex-col gap-2 rounded-md border border-dashed p-3', over ? 'border-primary bg-info-faint' : 'border-line-strong')}
      >
        <div className="flex flex-wrap items-center gap-2">
          {!full && <AttachButton onPick={pick} disabled={disabled} />}
          <span className="text-sm text-ink-500">
            {full ? `${MAX_ACTIVITY_FILES} files, the most an activity can have.` : over ? 'Let go to add them here.' : <><span className="hidden md:inline">Or drop them here. </span>Up to {MAX_ACTIVITY_FILES} files, 5 MB each.</>}
          </span>
        </div>
        {count > 0 && (
          <ul className="flex flex-col gap-0.5">
            {kept.map((f) => row(f.id, f.name, f.size, () => onKept(kept.filter((x) => x !== f))))}
            {chosen.map((f) => row(keyOf(f), f.name, f.size, () => onChosen(chosen.filter((x) => x !== f))))}
          </ul>
        )}
        {problems.length > 0 && (
          <div role="alert" className="flex flex-col gap-1 text-sm text-danger-text">
            {problems.map((p) => <p key={p} className="break-words">{p}</p>)}
          </div>
        )}
      </div>
    </div>
  );
}
