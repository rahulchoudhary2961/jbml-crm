import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { withCompanyWide } from '../common/access.js';

export type DocumentKind = 'quote' | 'invoice';
/** What a stage or a status stands for: still in work, won (accepted, paid) or lost (rejected, cancelled). */
export type Outcome = 'open' | 'won' | 'lost';

/** The statuses each kind of document can have, in their usual order. */
export const DOCUMENT_STATUSES: Record<DocumentKind, readonly string[]> = {
  quote: ['draft', 'sent', 'viewed', 'accepted', 'rejected'],
  invoice: ['draft', 'sent', 'viewed', 'overdue', 'paid', 'cancelled'],
};
/** The outcome of a status, as the stages have it (document_stage_for in migration 070). */
export const outcomeOf = (status: string): Outcome => (status === 'accepted' || status === 'paid' ? 'won' : status === 'rejected' || status === 'cancelled' ? 'lost' : 'open');

export interface LockedDocument {
  id: string;
  invoice_type: DocumentKind;
  status: string;
  stage_id: string | null;
  payment_status: string;
  paid_amount_in_paise: number;
  invoice_date: string;
  due_date: string | null;
}

/** The document, locked for a change. Null when this person cannot see it; refused when they can see it but not change it. */
export async function lockDocument(client: PoolClient, id: string): Promise<LockedDocument | null> {
  const doc = (await client.query(`SELECT id, invoice_type, status, stage_id, payment_status, paid_amount_in_paise, invoice_date, due_date FROM invoices WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (doc) return doc as LockedDocument;
  const seen = (await client.query(`SELECT invoice_type FROM invoices WHERE id = $1`, [id])).rows[0];
  if (seen) throw new ForbiddenException(`You can see this ${seen.invoice_type} but your role does not let you change it.`);
  return null;
}

/** Whether a quote has been turned into an invoice that still stands. The invoice can belong to someone whose documents this person does not see, so the whole company is looked at. */
export async function hasInvoice(client: PoolClient, quoteId: string): Promise<boolean> {
  const r = await withCompanyWide(client, () => client.query(`SELECT 1 FROM invoices WHERE source_quote_id = $1 AND status <> 'cancelled' LIMIT 1`, [quoteId]));
  return r.rows.length > 0;
}

/**
 * The rules for where a quote or an invoice may go (CRM-39). One place for every way of moving it: the board, the list, the editor, a rule,
 * a workflow and the status route, so they all give the same answer. Refuses with a sentence for the person; anything else may go ahead.
 *
 * - a cancelled invoice keeps its number and stays cancelled, and a paid one stays paid
 * - an invoice becomes paid when its payments are recorded, and is cancelled only while it has none
 * - a quote that has an invoice stays accepted
 */
export async function checkMove(client: PoolClient, doc: LockedDocument, to: Outcome): Promise<void> {
  if (doc.invoice_type === 'invoice') {
    if (doc.status === 'cancelled') throw new BadRequestException('This invoice is cancelled and its number stays used, so it cannot come back. Make a new invoice instead');
    if (doc.status === 'paid' || doc.payment_status === 'paid') throw new BadRequestException('A paid invoice stays paid');
    if (to === 'won') throw new BadRequestException('An invoice becomes paid when its payments are recorded. Record the payment instead');
    if (to === 'lost' && Number(doc.paid_amount_in_paise) > 0) throw new BadRequestException('An invoice with payments cannot be cancelled');
  } else if (doc.status === 'accepted' && to !== 'won' && (await hasInvoice(client, doc.id))) {
    throw new BadRequestException('This quote already has an invoice, so it stays accepted');
  }
}

/** Refuses a status this kind of document cannot have, naming the ones it can. */
export function cleanStatus(kind: DocumentKind, status: unknown): string {
  const all = DOCUMENT_STATUSES[kind];
  if (typeof status === 'string' && all.includes(status)) return status;
  throw new BadRequestException(`${kind === 'quote' ? 'A quote' : 'An invoice'} can be ${all.slice(0, -1).join(', ')} or ${all[all.length - 1]}`);
}
