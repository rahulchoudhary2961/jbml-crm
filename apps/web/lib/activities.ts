// Files on activities (CRM-31): their limits, and sending, saving and removing them.
import { api, ApiError } from './api';
import { apiFile, apiUpload, saveBlob } from './documents';

export interface ActivityFile {
  id: string;
  name: string;
  size: number;
  type: string;
  added_by: string | null;
  added_at: string;
}

/** The API's own limits, so a file it would refuse is named before it is sent. */
export const MAX_ACTIVITY_FILES = 10;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

/** "840 bytes", "48 KB", "1.2 MB". */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} byte${bytes === 1 ? '' : 's'}`;
  const kb = Math.round(bytes / 1024);
  return kb < 1000 ? `${kb} KB` : `${Number((bytes / 1024 / 1024).toFixed(1))} MB`;
}

/** “a.pdf”, “b.pdf” and 3 more. */
function names(list: string[]): string {
  const shown = list.slice(0, 2).map((n) => `“${n}”`);
  return list.length > 2 ? `${shown.join(', ')} and ${list.length - 2} more` : shown.join(' and ');
}

/** Parts the chosen files into those that can go, and a sentence for each reason why the others cannot. `have` counts the files already there. */
export function sortFiles(chosen: File[], have: number): { good: File[]; problems: string[] } {
  const big = chosen.filter((f) => f.size > MAX_FILE_BYTES);
  const empty = chosen.filter((f) => f.size === 0);
  const fine = chosen.filter((f) => f.size > 0 && f.size <= MAX_FILE_BYTES);
  const good = fine.slice(0, Math.max(0, MAX_ACTIVITY_FILES - have));
  const over = fine.slice(good.length);
  const problems: string[] = [];
  if (big.length) problems.push(`${names(big.map((f) => f.name))} ${big.length === 1 ? 'is over 5 MB, so it was not added. Make it smaller, or put a link to it' : 'are over 5 MB, so they were not added. Make them smaller, or put links to them'} in the description.`);
  if (empty.length) problems.push(`${names(empty.map((f) => f.name))} ${empty.length === 1 ? 'is empty, so it was' : 'are empty, so they were'} not added.`);
  if (over.length) problems.push(`An activity can have at most ${MAX_ACTIVITY_FILES} files, so ${names(over.map((f) => f.name))} ${over.length === 1 ? 'was' : 'were'} not added.`);
  return { good, problems };
}

/** What was dropped: its files, and a sentence about any folder, which a browser cannot send. To be called while the drop is being handled. */
export function droppedFiles(data: DataTransfer): { files: File[]; problems: string[] } {
  const folders = new Set([...data.items].map((i) => i.webkitGetAsEntry?.()).filter((e) => e?.isDirectory).map((e) => e!.name));
  return {
    files: [...data.files].filter((f) => !folders.has(f.name)),
    problems: folders.size ? [`${names([...folders])} ${folders.size === 1 ? 'is a folder. Open it' : 'are folders. Open them'} and choose the files inside.`] : [],
  };
}

/** A connection that drops, or a file moved after it was chosen, reaches us only as "Failed to fetch"; a fault of the server says nothing useful either. */
function inWords(err: unknown, lost: string): Error {
  if (!(err instanceof ApiError)) return new Error(lost);
  return err.status >= 500 ? new Error('Something went wrong on the server. Try again in a minute.') : err;
}

export async function sendActivityFile(activityId: string, file: File): Promise<void> {
  try {
    await apiUpload(`/crm-activities/${activityId}/files?${new URLSearchParams({ name: file.name, type: file.type })}`, file, 'POST');
  } catch (err) {
    throw inWords(err, 'It did not get through. Check your internet connection, and that the file is still where it was, then try again.');
  }
}

/** Saves a file of an activity to the person's own computer or phone. */
export async function saveActivityFile(activityId: string, file: ActivityFile): Promise<void> {
  try {
    saveBlob(await apiFile(`/crm-activities/${activityId}/files/${file.id}`), file.name);
  } catch (err) {
    throw inWords(err, 'The file did not arrive. Check your internet connection and try again.');
  }
}

export async function removeActivityFile(activityId: string, file: ActivityFile): Promise<void> {
  try {
    await api(`/crm-activities/${activityId}/files/${file.id}`, { method: 'DELETE' });
  } catch (err) {
    // Somebody else removed it first, which is what was asked for.
    if (err instanceof ApiError && err.status === 404) return;
    throw inWords(err, 'It was not removed. Check your internet connection and try again.');
  }
}

/** One thing to do with a file of a saved activity, and why it did not work the last time. */
export interface FileJob {
  key: string;
  name: string;
  /** What did not happen when it fails: "added" or "removed". */
  what: 'added' | 'removed';
  run: () => Promise<void>;
  problem?: string;
}

let serial = 0;
export const sendJob = (activityId: string, file: File): FileJob => ({ key: `add-${++serial}`, name: file.name, what: 'added', run: () => sendActivityFile(activityId, file) });
export const removeJob = (activityId: string, file: ActivityFile): FileJob => ({ key: `remove-${file.id}`, name: file.name, what: 'removed', run: () => removeActivityFile(activityId, file) });

/** Does them one after the other, so a slow line is not split between files. Gives back the ones that failed, each with its reason. */
export async function runJobs(jobs: FileJob[], onStep?: (n: number) => void): Promise<FileJob[]> {
  const failed: FileJob[] = [];
  for (const [i, job] of jobs.entries()) {
    onStep?.(i + 1);
    try {
      await job.run();
    } catch (err) {
      failed.push({ ...job, problem: err instanceof Error ? err.message : 'Something went wrong. Try again.' });
    }
  }
  return failed;
}
