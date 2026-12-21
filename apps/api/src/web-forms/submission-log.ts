import { createHash } from 'crypto';

export type Answer = { key: string; label: string; value: string };
export type ConsentRecord = { text: string; hash: string; version: number; ticked: boolean; at: string };

/** A short fingerprint of the exact consent text a visitor saw. */
export const consentHash = (text: string) => createHash('sha256').update(text.trim()).digest('hex').slice(0, 16);

/** A time as people in India read it: 21 Dec 2026, 3:05 pm IST. */
export function istText(d: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).formatToParts(d);
  const p = (t: string) => parts.find((x) => x.type === t)?.value ?? '';
  return `${p('day')} ${p('month')} ${p('year')}, ${p('hour')}:${p('minute')} ${p('dayPeriod').toLowerCase()} IST`;
}

export const LOG_LIMIT = 5000;

/**
 * The whole submission as one timeline line: the form, what happened to the record, every answer, the campaign tags and the consent.
 * Kept under the timeline's 5,000 characters; if the answers are longer, the rest are counted, not silently dropped.
 */
export function submissionText(s: { formName: string; outcome: string; answers: Answer[]; hidden: Record<string, string>; consent: ConsentRecord | null; at: Date; changes?: string[] }): string {
  const head = `Web form “${s.formName}”: ${s.outcome}. Sent ${istText(s.at)}.`;
  const tail: string[] = [];
  if (s.changes?.length) tail.push(`Changed on this record: ${s.changes.join('; ')}`);
  const hid = Object.entries(s.hidden);
  if (hid.length) tail.push(`Page tags: ${hid.map(([k, v]) => `${k}=${v}`).join(', ')}`);
  if (s.consent) {
    tail.push(`Consent ${s.consent.ticked ? 'given' : 'not given'} ${istText(new Date(s.consent.at))} (version ${s.consent.version}, ${s.consent.hash}): “${s.consent.text.slice(0, 600)}”`);
  }
  const reserve = head.length + tail.join('\n').length + 80;
  const lines: string[] = [];
  let used = reserve;
  let left = 0;
  for (const a of s.answers) {
    const line = `${a.label}: ${a.value.slice(0, 500)}`;
    if (used + line.length + 1 > LOG_LIMIT) left++;
    else { lines.push(line); used += line.length + 1; }
  }
  if (left) lines.push(`…and ${left} more answer${left === 1 ? '' : 's'} (kept in the form's submissions)`);
  return [head, ...lines, ...tail].join('\n').slice(0, LOG_LIMIT);
}
