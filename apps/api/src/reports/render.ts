import type { Funnel } from './funnels.service.js';
import { formatDay, rupees } from './period.js';
import type { PersonRow, PlanRow } from './reports.service.js';

export const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const th = 'text-align:left;padding:6px 8px;border-bottom:1px solid #d9d9d9;font-weight:600';
const td = 'padding:6px 8px;border-bottom:1px solid #eee';
const num = 'text-align:right;';

const table = (head: string[], rows: (string | number)[][]) =>
  `<table style="border-collapse:collapse;width:100%;font-size:14px"><thead><tr>${head
    .map((h, i) => `<th style="${th}${i ? ';' + num : ''}">${esc(h)}</th>`)
    .join('')}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((c, i) => `<td style="${td}${i ? ';' + num : ''}">${esc(c)}</td>`).join('')}</tr>`)
    .join('')}</tbody></table>`;

const section = (title: string, body: string) => `<h2 style="font-size:16px;margin:20px 0 8px">${esc(title)}</h2>${body}`;

export const wrap = (title: string, sub: string, body: string) =>
  `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1a1a1a;max-width:640px;margin:0 auto;padding:16px">` +
  `<h1 style="font-size:20px;margin:0 0 4px">${esc(title)}</h1><p style="margin:0 0 12px;color:#666">${esc(sub)}</p>${body}` +
  `<p style="margin-top:24px;color:#888;font-size:12px">Numbers are the ones the owner of this schedule can see. Dates are in IST.</p></body></html>`;

export function funnelHtml(f: Funnel, heading: string): string {
  const money = f.kind === 'deals';
  const head = ['Stage', 'Records', ...(money ? ['Value'] : [])];
  const rows: (string | number)[][] = [
    ...f.stages.map((s) => [s.name, s.count, ...(money ? [rupees(s.value_in_paise)] : [])]),
    ['Closed won', f.won.count, ...(money ? [rupees(f.won.value_in_paise)] : [])],
    ['Closed lost', f.lost.count, ...(money ? [rupees(f.lost.value_in_paise)] : [])],
  ];
  const note = f.kind === 'leads' && f.direct ? `<p style="color:#666;font-size:13px">${f.direct === 1 ? '1 lead was' : `${f.direct} leads were`} added already won or lost, so ${f.direct === 1 ? 'it is' : 'they are'} in no open stage.</p>` : '';
  return section(`${heading}${f.pipeline ? ` · ${f.pipeline.name}` : ''}`, table(head, rows) + note);
}

export function peopleHtml(rows: PersonRow[], name: (id: string | null) => string): string {
  if (rows.length === 0) return '<p>No activity in this period.</p>';
  return section(
    'Per person',
    table(
      ['Person', 'New leads', 'Converted', 'Lost leads', 'New deals', 'Won', 'Won value', 'Lost deals', 'Activities done', 'Overdue'],
      rows.map((r) => [name(r.owner_id), r.leads_new, r.leads_converted, r.leads_lost, r.deals_new, r.deals_won, rupees(r.deals_won_value_in_paise), r.deals_lost, r.activities_completed, r.activities_overdue])
    )
  );
}

export function planHtml(rows: PlanRow[], name: (id: string | null) => string, month: string): string {
  const [y, m] = month.split('-').map(Number);
  const label = formatDay(`${y}-${String(m).padStart(2, '0')}-01`).slice(3);
  const pct = (r: PlanRow) => (r.target_in_paise > 0 ? `${Math.round((r.actual_in_paise / r.target_in_paise) * 100)}%` : '–');
  const withTarget = rows.filter((r) => r.target_in_paise > 0 || r.actual_in_paise > 0);
  if (withTarget.length === 0) return section(`Sales plan · ${label}`, '<p>No targets or wins this month.</p>');
  return section(`Sales plan · ${label}`, table(['Person', 'Target', 'Won', 'Done'], withTarget.map((r) => [name(r.user_id), rupees(r.target_in_paise), rupees(r.actual_in_paise), pct(r)])));
}
