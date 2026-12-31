import { randomUUID } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { cleanDetails } from '../crm-lists/detail-templates.service.js';
import type { DatabaseService } from '../database/database.service.js';
import { cleanPan, cleanStateCode, parseGstin } from './gst.js';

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
export async function cleanDetailSets(db: DatabaseService, tenantId: string, sent: unknown, existing: DetailSet[] = []): Promise<DetailSet[]> {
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
      const legal = await cleanDetails(db, tenantId, 'company', { detail_template_id: s.detail_template_id ?? null, details: s.details ?? {} }, cur);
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
