import { randomUUID } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { KIND_COLUMN, cleanDetails, detailColumns, sheetDetails, type DetailTemplate } from '../crm-lists/detail-templates.service.js';
import type { DatabaseService } from '../database/database.service.js';
import { GST_STATES, cleanPan, cleanStateCode, parseGstin } from './gst.js';
import { UUID } from './list-sql.js';
import { cell } from './sheet.js';

/** One further set of a client's legal details (CRM-08): for example its GST registration in another state. */
export type DetailSet = {
  id: string;
  name: string;
  gstin: string | null;
  pan: string | null;
  state_code: string | null;
  address: string | null;
  detail_template_id: string | null;
  details: Record<string, string>;
  /** Used when nobody chooses. Without one, the client's main details are. */
  is_default: boolean;
};
export const MAX_DETAIL_SETS = 20;

/** Checks the sets sent for a client. A set keeps its id, because quotes and invoices remember which one they were billed with. */
export async function cleanDetailSets(db: DatabaseService, tenantId: string, sent: unknown, existing: DetailSet[] = [], templates?: DetailTemplate[]): Promise<DetailSet[]> {
  if (sent === null) return [];
  if (!Array.isArray(sent)) throw new BadRequestException('detail_sets must be a list');
  // After a merge a client can have more than the limit: those can be kept or removed, not added to.
  if (sent.length > Math.max(MAX_DETAIL_SETS, existing.length)) throw new BadRequestException(`A client can have up to ${MAX_DETAIL_SETS} further sets of details`);
  const out: DetailSet[] = [];
  for (const raw of sent) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException('Each set of details needs a name');
    const s = raw as Record<string, unknown>;
    const text = (v: unknown, max: number, what: string) => {
      if (v === undefined || v === null) return '';
      if (typeof v !== 'string') throw new BadRequestException(`${what} must be text`);
      const t = v.replaceAll('\0', '').trim();
      if (t.length > max) throw new BadRequestException(`${what} is too long (at most ${max} characters)`);
      return t;
    };
    const name = text(s.name, 60, 'The name of the details').replace(/\s+/g, ' ');
    if (!name) throw new BadRequestException('Give each set of details a name, for example Karnataka branch');
    if (name.toLowerCase() === 'main details' || out.some((o) => o.name.toLowerCase() === name.toLowerCase())) throw new BadRequestException(`This client has two sets of details called “${name}”`);
    const cur = existing.find((e) => e.id === s.id);
    if (out.some((o) => o.id === cur?.id)) throw new BadRequestException('The same set of details was sent twice');
    try {
      const { gstin, state } = parseGstin(typeof s.gstin === 'string' ? s.gstin.trim() : s.gstin);
      const legal = await cleanDetails(db, tenantId, 'company', { detail_template_id: s.detail_template_id ?? null, details: s.details ?? {} }, cur, templates);
      out.push({
        id: cur?.id ?? randomUUID(),
        name,
        gstin,
        // The state and PAN are inside the GSTIN.
        pan: gstin ? gstin.slice(2, 12) : cleanPan(s.pan),
        state_code: state ?? cleanStateCode(s.state_code),
        address: text(s.address, 1000, 'The address') || null,
        detail_template_id: legal?.detail_template_id ?? null,
        details: legal?.details ?? {},
        is_default: s.is_default === true,
      });
    } catch (err) {
      if (err instanceof BadRequestException) throw new BadRequestException(`${name}: ${err.message}`);
      throw err;
    }
  }
  if (out.filter((o) => o.is_default).length > 1) throw new BadRequestException('Only one set of details can be the one used by default');
  return out;
}

/** The set chosen for a document: undefined when nobody chose, null for the main details. */
export function cleanSetId(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return v;
  if (typeof v !== 'string' || !UUID.test(v)) throw new BadRequestException('Those details are not this customer’s. Choose them again');
  return v;
}

/** What a set has besides its legal details, with the names of the columns. */
const SET_PARTS: [string, string][] = [['name', 'Set name'], ['gstin', 'Set GSTIN'], ['pan', 'Set PAN'], ['state', 'Set state'], ['address', 'Set address'], ['default', 'Set used by default']];
/** The columns of one further set in a sheet. In the file each heading carries the set's number: "Details 2: Set name". The main details are 1. */
export const setColumns = (templates: DetailTemplate[]): { code: string; label: string }[] => [
  ...SET_PARTS.map(([code, label]) => ({ code, label })),
  { code: 'kind_of_client', label: KIND_COLUMN },
  ...detailColumns(templates, 'company').map((c) => ({ code: `detail:${c.code}`, label: c.heading.replace(/^Details: /, '') })),
];
const stateCode = (v: string) => Object.entries(GST_STATES).find(([code, name]) => code === v.padStart(2, '0') || name.toLowerCase() === v.toLowerCase())?.[0] ?? v;

/** The value of one of those columns for a set, as an export writes it. */
export function setCell(s: DetailSet, code: string, kinds: Map<string, string>): string {
  if (code === 'state') return s.state_code ? (GST_STATES[s.state_code] ?? s.state_code) : '';
  if (code === 'default') return s.is_default ? 'Yes' : '';
  if (code === 'kind_of_client') return kinds.get(s.detail_template_id ?? '') ?? '';
  if (code.startsWith('detail:')) return s.details?.[code.slice(7)] ?? '';
  return (s as unknown as Record<string, string | null>)[code] ?? '';
}

/** The further sets in one row of a sheet (CRM-08), from its "set:<number>:<column>" cells, checked as on the form. */
export async function sheetSets(db: DatabaseService, tenantId: string, templates: DetailTemplate[], row: Record<string, unknown> | undefined): Promise<DetailSet[]> {
  const by = new Map<number, Record<string, string>>();
  for (const [key, raw] of Object.entries(row ?? {})) {
    const m = /^set:(\d{1,2}):(.+)$/.exec(key);
    const v = m && cell(raw);
    if (!m || !v || /^(-+|n\/?a|nil|none)$/i.test(v)) continue;
    by.set(Number(m[1]), { ...by.get(Number(m[1])), [m[2]]: v });
  }
  const sent = [...by].sort(([a], [b]) => a - b).map(([n, s]) => {
    const name = s.name || `Details ${n}`;
    const yes = /^(yes|y|true|1)$/i.test(s.default ?? '');
    if (s.default && !yes && !/^(no|n|false|0)$/i.test(s.default)) throw new BadRequestException(`${name}: “Set used by default” is Yes or No`);
    const asked = Object.keys(s).some((k) => k === 'kind_of_client' || k.startsWith('detail:'));
    try {
      return { name, gstin: s.gstin?.replace(/\s/g, ''), pan: s.pan, state_code: s.state ? stateCode(s.state) : null, address: s.address, is_default: yes, ...(asked ? sheetDetails(templates, 'company', s) : {}) };
    } catch (err) {
      if (err instanceof BadRequestException) throw new BadRequestException(`${name}: ${err.message}`);
      throw err;
    }
  });
  return cleanDetailSets(db, tenantId, sent, [], templates);
}

type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };
/** The part of a billed customer that a set of details decides. */
type Billed = { address: string | null; gstin: string | null; state: string | null; details: string | null };

/**
 * A customer billed with one of its sets. `chosen` is the set's id, null for the main details, and undefined when nobody chose: then the
 * client's default is used. `sets` must be the client's own, so another client's set is refused.
 */
export async function withDetailSet<T extends Billed>(client: Q, main: T, sets: DetailSet[] | null, chosen: string | null | undefined, person: boolean): Promise<T & { set: string | null }> {
  const set = chosen === undefined ? sets?.find((s) => s.is_default) : chosen === null ? undefined : sets?.find((s) => s.id === chosen);
  if (chosen && !set) throw new BadRequestException('Those details are not this customer’s. Choose them again');
  if (!set) return { ...main, set: null };
  const legal = (await client.query(`SELECT crm_details_text($1, $2, false) AS t`, [set.detail_template_id, JSON.stringify(set.details)])).rows[0].t as string | null;
  return {
    ...main,
    // Its own address or none: the main one belongs to another registration.
    address: set.address,
    gstin: set.gstin,
    state: set.state_code ?? main.state,
    // As with the main details, a person's PAN is printed, and a company's is not.
    details: [person && set.pan ? `PAN: ${set.pan}` : '', legal].filter(Boolean).join('\n') || null,
    set: set.id,
  };
}
