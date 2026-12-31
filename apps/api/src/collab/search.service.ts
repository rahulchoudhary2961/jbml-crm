import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { phonePattern } from '../common/contact-points.js';

type Ctx = { tenantId: string; userId: string };
export interface Hit {
  type: string;
  id: string;
  title: string;
  subtitle: string | null;
  link: string;
}

/**
 * Global search (COL-13) across people, leads, contacts, companies, deals, tasks,
 * invoices and chat messages. Every query runs under row-level security, so results
 * respect permissions: private projects and other people's chats never show.
 */
@Injectable()
export class SearchService {
  constructor(private db: DatabaseService) {}

  async search(ctx: Ctx, raw: string): Promise<{ query: string; results: Hit[]; took_ms: number }> {
    const started = Date.now();
    const q = String(raw ?? '').trim().slice(0, 100);
    if (q.length < 2) return { query: q, results: [], took_ms: 0 };
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    // Any digits are tried on leads and contacts. A GSTIN has digits too, so companies are searched by phone only when the text is a number.
    const phone = phonePattern(q.replace(/\D/g, ''));
    const number = phonePattern(q);

    const sql = `
      (SELECT 'person' AS type, id::text, COALESCE(full_name, email) AS title, email AS subtitle, '/settings/team' AS link
         FROM tenant_members() WHERE status = 'active' AND (full_name ILIKE $1 OR email ILIKE $1) LIMIT 5)
      UNION ALL
      (SELECT 'lead', id::text, crm_lead_name(name, first_name, last_name, salutation, company_name), COALESCE(phone, email, source), '/leads?open=' || id
         FROM leads WHERE name ILIKE $1 OR email ILIKE $1 OR gstin ILIKE $1 OR ($2::text IS NOT NULL AND EXISTS (SELECT 1 FROM lead_point_keys k WHERE k.lead_id = leads.id AND k.kind = 'phone' AND k.key LIKE $2))
         ORDER BY created_at DESC LIMIT 5)
      UNION ALL
      (SELECT 'contact', p.id::text, crm_person_name(p.first_name, p.last_name, p.salutation), COALESCE(c.name, p.phone_normalized, p.email), '/contacts?open=' || p.id
         FROM contacts p LEFT JOIN companies c ON c.id = p.company_id
         WHERE p.first_name || ' ' || COALESCE(p.last_name, '') ILIKE $1
            OR EXISTS (SELECT 1 FROM contact_point_keys k WHERE k.contact_id = p.id AND ((k.kind = 'email' AND k.key ILIKE $1) OR ($2::text IS NOT NULL AND k.kind = 'phone' AND k.key LIKE $2))) LIMIT 5)
      UNION ALL
      (SELECT 'company', id::text, name, COALESCE(gstin, phone, email), '/contacts?company=' || id
         FROM companies WHERE name ILIKE $1 OR gstin ILIKE $1
            OR EXISTS (SELECT 1 FROM company_point_keys k WHERE k.company_id = companies.id AND ((k.kind = 'email' AND k.key ILIKE $1) OR ($3::text IS NOT NULL AND k.kind = 'phone' AND k.key LIKE $3))) LIMIT 5)
      UNION ALL
      (SELECT 'deal', id::text, name, status, '/deals/' || id FROM deals WHERE name ILIKE $1 ORDER BY updated_at DESC LIMIT 5)
      UNION ALL
      (SELECT 'task', id::text, title, '#' || number, '/tasks/' || id FROM tasks WHERE title ILIKE $1 OR description ILIKE $1
         ORDER BY updated_at DESC LIMIT 5)
      UNION ALL
      (SELECT CASE WHEN invoice_type = 'quote' THEN 'quote' ELSE 'invoice' END, id::text, invoice_number, bill_to_name, '/invoices?open=' || id
         FROM invoices WHERE invoice_number ILIKE $1 OR bill_to_name ILIKE $1 ORDER BY created_at DESC LIMIT 5)
      UNION ALL
      (SELECT 'message', m.id::text, left(m.body, 120), to_char(m.created_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY'), '/messenger?chat=' || m.chat_id
         FROM messages m WHERE m.deleted_at IS NULL AND m.body ILIKE $1 ORDER BY m.created_at DESC LIMIT 5)`;
    const r = await this.db.query(sql, [like, phone, number], ctx);
    return { query: q, results: r.rows, took_ms: Date.now() - started };
  }
}
