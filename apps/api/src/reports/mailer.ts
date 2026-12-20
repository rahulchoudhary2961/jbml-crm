import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

export interface ReportMessage {
  tenantId: string;
  scheduleId?: string;
  runId?: string;
  toUserId?: string;
  to: string;
  subject: string;
  html: string;
}

/**
 * How report emails leave the system. No email provider is chosen yet (phase 9), so the default writes each message to the
 * company's outbox table and the log. A real provider is another class with this one method, bound to ReportMailer in
 * ReportsModule; nothing else changes. send() throws when the message could not be handed over.
 */
export abstract class ReportMailer {
  abstract send(message: ReportMessage): Promise<void>;
}

@Injectable()
export class OutboxReportMailer extends ReportMailer {
  private log = new Logger('ReportMailer');

  constructor(private db: DatabaseService) {
    super();
  }

  async send(m: ReportMessage): Promise<void> {
    const r = await this.db.query(
      `INSERT INTO report_outbox (tenant_id, schedule_id, run_id, to_user_id, to_email, subject, html)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [m.tenantId, m.scheduleId ?? null, m.runId ?? null, m.toUserId ?? null, m.to, m.subject, m.html],
      { tenantId: m.tenantId, system: true }
    );
    this.log.log(`Report email ${r.rows[0].id} queued in the outbox: "${m.subject}"`);
  }
}
