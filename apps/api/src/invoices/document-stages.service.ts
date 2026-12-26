import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { showDeleted } from '../common/recycle.js';
import { companyWide } from '../common/access.js';

export type DocumentKind = 'quote' | 'invoice';
export type DocumentStage = {
  id: string;
  code: string;
  name: string;
  position: number;
  semantic: 'open' | 'won' | 'lost';
  /** The invoices.status a document has while it sits in this stage. */
  status: string;
  color: string | null;
  is_system: boolean;
};

/** The colours a stage can have: the design system's chip tones (same as lead stages). */
export const DOCUMENT_STAGE_COLORS = ['info', 'success', 'warning', 'danger', 'ai', 'neutral', 'amber'] as const;
const MAX_STAGES = 20;
/** What a stage the company adds stands for, by kind of document and outcome. */
const STATUS_FOR: Record<DocumentKind, Record<DocumentStage['semantic'], string>> = {
  quote: { open: 'sent', won: 'accepted', lost: 'rejected' },
  invoice: { open: 'sent', won: 'paid', lost: 'cancelled' },
};

export function cleanKind(v: unknown): DocumentKind {
  if (v !== 'quote' && v !== 'invoice') throw new BadRequestException('kind must be quote or invoice');
  return v;
}

/**
 * Each company's quote stages and invoice stages (CRM-39). Draft always comes first and cannot go; the stages the app moves documents to
 * (Accepted and Rejected for quotes, Paid and Cancelled for invoices) can be renamed and recoloured but not removed. Every other stage
 * can be added, renamed, reordered, recoloured and removed; a stage that still holds documents is removed only with another stage of the same kind to move them to.
 */
@Injectable()
export class DocumentStagesService {
  constructor(private db: DatabaseService) {}

  /** Stages of one kind in order, with how many documents sit in each (quotes in the recycle bin included, as they come back with their stage). */
  async list(tenantId: string, kind: DocumentKind) {
    const r = await this.db.query(
      `SELECT s.id, s.code, s.name, s.position, s.semantic, s.status, s.color, s.is_system,
              (SELECT count(*)::int FROM invoices i WHERE i.stage_id = s.id) AS document_count
         FROM document_stages s WHERE s.kind = $1 ORDER BY s.position`,
      [kind],
      { tenantId }
    );
    return { kind, stages: r.rows, max_stages: MAX_STAGES };
  }

  /** Replaces the whole stage list of one kind. */
  async save(ctx: { tenantId: string; userId?: string }, body: { kind?: unknown; stages?: unknown; move_to?: Record<string, string> }) {
    const kind = cleanKind(body?.kind);
    const incoming = Array.isArray(body?.stages) ? (body.stages as Record<string, unknown>[]) : null;
    if (!incoming || incoming.length < 2) throw new BadRequestException('Send the stages in order');
    if (incoming.length > MAX_STAGES) throw new BadRequestException(`A company can have at most ${MAX_STAGES} ${kind} stages`);

    await this.db.transaction(async (client) => {
      // Documents in the recycle bin still sit in a stage: they move with the rest.
      await showDeleted(client);
      await companyWide(client);
      const existing = new Map<string, DocumentStage>(
        (await client.query(`SELECT id, code, name, position, semantic, status, color, is_system FROM document_stages WHERE kind = $1 FOR UPDATE`, [kind])).rows.map((s: DocumentStage) => [s.code, s])
      );
      const seen = new Set<string>();
      const names = new Set<string>();
      const next = incoming.map((raw, i) => {
        const name = typeof raw?.name === 'string' ? raw.name.trim() : '';
        if (!name) throw new BadRequestException('Every stage needs a name');
        if (name.length > 40) throw new BadRequestException('Keep stage names under 40 characters');
        if (names.has(name.toLowerCase())) throw new BadRequestException(`Two stages are called “${name}”`);
        names.add(name.toLowerCase());
        let code = typeof raw?.code === 'string' && raw.code ? raw.code : null;
        if (code && !existing.has(code)) throw new BadRequestException('One of the stages no longer exists. Reload and try again');
        if (code && seen.has(code)) throw new BadRequestException('A stage appears twice');
        const fixed = code ? existing.get(code)! : null;
        if (!code) code = `s_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
        seen.add(code);
        const semantic = (fixed ? fixed.semantic : raw?.semantic) as DocumentStage['semantic'];
        if (semantic !== 'open' && semantic !== 'lost' && semantic !== 'won') throw new BadRequestException(`“${name}” needs a kind`);
        // An invoice reaches Paid only through payments, so a stage the company adds cannot be a "paid" stage.
        if (!fixed && kind === 'invoice' && semantic === 'won') throw new BadRequestException('An invoice becomes paid when its payments are recorded, so a new stage cannot be a “paid” stage');
        const color = raw?.color === undefined || raw?.color === null || raw?.color === '' ? null : String(raw.color);
        if (color !== null && !(DOCUMENT_STAGE_COLORS as readonly string[]).includes(color)) throw new BadRequestException(`“${name}” has a colour that is not in the palette`);
        return { code, name, position: i + 1, semantic, status: fixed ? fixed.status : STATUS_FOR[kind][semantic], color, isNew: !fixed };
      });
      if (next[0].code !== 'draft') throw new BadRequestException('“Draft” stays the first stage');

      const removed = [...existing.keys()].filter((c) => !seen.has(c));
      if (removed.some((c) => existing.get(c)!.is_system)) throw new BadRequestException(`“${existing.get(removed.find((c) => existing.get(c)!.is_system)!)!.name}” cannot be removed`);
      for (const code of removed) {
        const gone = existing.get(code)!;
        const n = (await client.query(`SELECT count(*)::int AS n FROM invoices WHERE stage_id = $1`, [gone.id])).rows[0].n as number;
        if (n === 0) continue;
        const targetCode = body?.move_to?.[code];
        const t = next.find((s) => s.code === targetCode);
        const noun = kind === 'quote' ? 'quote' : 'invoice';
        if (!t || t.semantic !== gone.semantic) {
          throw new BadRequestException(`${n} ${noun}${n === 1 ? ' is' : 's are'} in “${gone.name}”. Choose another ${gone.semantic === 'open' ? '“in work”' : gone.semantic === 'won' ? '“won”' : '“lost”'} stage to move ${n === 1 ? 'it' : 'them'} to first.`);
        }
        // New stages are not saved yet, so a document can only move to a stage that already exists.
        const target = existing.get(t.code);
        if (!target) throw new BadRequestException('Save the new stage first, then move the documents to it');
        await client.query(`UPDATE invoices SET stage_id = $2, updated_at = now() WHERE stage_id = $1`, [gone.id, target.id]);
      }
      // A custom field required at a removed stage is no longer required there.
      for (const code of removed) await client.query(`UPDATE custom_fields SET required_stages = array_remove(required_stages, $2) WHERE entity = $1 AND $2 = ANY(required_stages)`, [kind, existing.get(code)!.id]);
      if (removed.length) await client.query(`DELETE FROM document_stages WHERE kind = $1 AND code = ANY($2::text[])`, [kind, removed]);

      // Names move through a temporary value first, so two stages can swap names.
      await client.query(`UPDATE document_stages SET name = '~' || code WHERE kind = $1 AND code = ANY($2::text[])`, [kind, next.filter((s) => !s.isNew).map((s) => s.code)]);
      for (const s of next) {
        if (s.isNew) {
          await client.query(
            `INSERT INTO document_stages (tenant_id, kind, code, name, position, semantic, status, color) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [ctx.tenantId, kind, s.code, s.name, s.position, s.semantic, s.status, s.color]
          );
        } else {
          await client.query(`UPDATE document_stages SET name = $3, position = $4, color = $5 WHERE kind = $1 AND code = $2`, [kind, s.code, s.name, s.position, s.color]);
        }
      }
    }, ctx);
    return this.list(ctx.tenantId, kind);
  }
}
