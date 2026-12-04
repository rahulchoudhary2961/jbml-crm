import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

@Injectable()
export class InvoicesService {
  constructor(private db: DatabaseService) {}

  // Business dates follow IST regardless of the server's timezone.
  todayInIST(): string {
    return new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
  }

  getCurrentFinancialYear(): string {
    const [year, month] = this.todayInIST().split('-').map(Number);
    const start = month >= 4 ? year : year - 1;
    return `${start}-${String(start + 1).slice(-2)}`;
  }

  // Quotes and invoices are separate series so invoice numbers stay consecutive.
  async getNextInvoiceNumber(
    tenantId: string,
    financialYear: string,
    invoiceType: 'quote' | 'invoice' = 'invoice'
  ): Promise<string> {
    const result = await this.db.query(
      `SELECT COALESCE(MAX(CAST(SUBSTRING(invoice_number, '\\d+$') AS INTEGER)), 0) as max_num
       FROM invoices WHERE tenant_id = $1 AND financial_year = $2 AND invoice_type = $3`,
      [tenantId, financialYear, invoiceType],
      { tenantId }
    );

    const nextNum = (result.rows[0]?.max_num || 0) + 1;
    const prefix = invoiceType === 'quote' ? 'Q/' : '';
    return `${prefix}${financialYear}/${String(nextNum).padStart(5, '0')}`;
  }

  calculateGST(
    subtotalInPaise: number,
    gstRate: number,
    placeOfSupply: string,
    tenantState?: string
  ) {
    const gstAmountInPaise = Math.round((subtotalInPaise * gstRate) / 100);

    let cgst = 0,
      sgst = 0,
      igst = 0;

    if (placeOfSupply === tenantState || !placeOfSupply) {
      cgst = Math.round(gstAmountInPaise / 2);
      sgst = gstAmountInPaise - cgst;
    } else {
      igst = gstAmountInPaise;
    }

    return { cgst, sgst, igst };
  }

  async getInvoices(
    tenantId: string,
    { skip = 0, take = 50, type = 'invoice', status }: { skip?: number; take?: number; type?: string; status?: string } = {}
  ) {
    let query = `SELECT id, invoice_number, invoice_date, due_date, invoice_type, status,
                        subtotal_in_paise, total_tax_in_paise, total_in_paise,
                        payment_status, paid_amount_in_paise, created_at
                 FROM invoices WHERE tenant_id = $1 AND invoice_type = $2`;
    const params: unknown[] = [tenantId, type];
    let paramCount = 3;

    if (status) {
      query += ` AND status = $${paramCount++}`;
      params.push(status);
    }

    query += ` ORDER BY created_at DESC LIMIT $${paramCount++} OFFSET $${paramCount++}`;
    params.push(take, skip);

    const result = await this.db.query(query, params, { tenantId });

    const countQuery = `SELECT COUNT(*) as count FROM invoices
                       WHERE tenant_id = $1 AND invoice_type = $2${status ? ` AND status = $3` : ''}`;
    const countResult = await this.db.query(
      countQuery,
      status ? [tenantId, type, status] : [tenantId, type],
      { tenantId }
    );

    return {
      invoices: result.rows,
      total: parseInt(countResult.rows[0].count),
    };
  }

  async createInvoice(
    tenantId: string,
    data: {
      deal_id?: string;
      contact_id?: string;
      invoice_type: 'quote' | 'invoice';
      invoice_date?: string;
      due_date?: string;
      place_of_supply?: string;
      notes?: string;
      terms_conditions?: string;
      owner_id?: string;
    }
  ) {
    const financialYear = this.getCurrentFinancialYear();
    const invoiceNumber = await this.getNextInvoiceNumber(tenantId, financialYear, data.invoice_type);

    const result = await this.db.query(
      `INSERT INTO invoices (tenant_id, deal_id, contact_id, invoice_type, invoice_number,
                             financial_year, invoice_date, due_date, place_of_supply,
                             notes, terms_conditions, owner_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING id, invoice_number, invoice_date, invoice_type, status,
                 subtotal_in_paise, total_tax_in_paise, total_in_paise, payment_status`,
      [
        tenantId,
        data.deal_id || null,
        data.contact_id || null,
        data.invoice_type,
        invoiceNumber,
        financialYear,
        data.invoice_date || this.todayInIST(),
        data.due_date || null,
        data.place_of_supply || null,
        data.notes || null,
        data.terms_conditions || null,
        data.owner_id || null,
      ],
      { tenantId }
    );

    return result.rows[0];
  }

  async addLineItem(
    tenantId: string,
    invoiceId: string,
    data: {
      product_id?: string;
      description: string;
      quantity: number;
      unit_price_in_paise: number;
      gst_rate: number;
    }
  ) {
    const lineTotal = Math.round(data.quantity * data.unit_price_in_paise);

    const result = await this.db.query(
      `INSERT INTO invoice_line_items (invoice_id, product_id, description, quantity,
                                       unit_price_in_paise, gst_rate, line_total_in_paise)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, description, quantity, unit_price_in_paise, gst_rate, line_total_in_paise`,
      [
        invoiceId,
        data.product_id || null,
        data.description,
        data.quantity,
        data.unit_price_in_paise,
        data.gst_rate,
        lineTotal,
      ],
      { tenantId }
    );

    await this.recalculateInvoiceTotals(tenantId, invoiceId);
    return result.rows[0];
  }

  async getLineItems(tenantId: string, invoiceId: string) {
    const result = await this.db.query(
      `SELECT id, description, quantity, unit_price_in_paise, gst_rate, line_total_in_paise
       FROM invoice_line_items WHERE invoice_id = $1`,
      [invoiceId],
      { tenantId }
    );

    return result.rows;
  }

  async recalculateInvoiceTotals(tenantId: string, invoiceId: string) {
    const lineItemsResult = await this.db.query(
      `SELECT line_total_in_paise, gst_rate
       FROM invoice_line_items WHERE invoice_id = $1`,
      [invoiceId],
      { tenantId }
    );

    const subtotal = lineItemsResult.rows.reduce((sum, row) => sum + (row.line_total_in_paise || 0), 0);

    const invoiceResult = await this.db.query(
      `SELECT place_of_supply FROM invoices WHERE id = $1`,
      [invoiceId],
      { tenantId }
    );

    const tenantResult = await this.db.query(
      `SELECT state FROM tenants WHERE id = $1`,
      [tenantId],
      { tenantId }
    );

    const placeOfSupply = invoiceResult.rows[0]?.place_of_supply;
    const tenantState = tenantResult.rows[0]?.state;

    let totalCgst = 0, totalSgst = 0, totalIgst = 0;

    for (const item of lineItemsResult.rows) {
      const { cgst, sgst, igst } = this.calculateGST(
        item.line_total_in_paise,
        item.gst_rate,
        placeOfSupply,
        tenantState
      );
      totalCgst += cgst;
      totalSgst += sgst;
      totalIgst += igst;
    }

    const totalTax = totalCgst + totalSgst + totalIgst;
    const total = subtotal + totalTax;

    await this.db.query(
      `UPDATE invoices
       SET subtotal_in_paise = $1, cgst_amount_in_paise = $2, sgst_amount_in_paise = $3,
           igst_amount_in_paise = $4, total_tax_in_paise = $5, total_in_paise = $6,
           updated_at = now()
       WHERE id = $7`,
      [subtotal, totalCgst, totalSgst, totalIgst, totalTax, total, invoiceId],
      { tenantId }
    );
  }

  async getInvoice(tenantId: string, invoiceId: string) {
    const result = await this.db.query(
      `SELECT id, invoice_number, invoice_date, due_date, invoice_type, status,
              subtotal_in_paise, cgst_amount_in_paise, sgst_amount_in_paise,
              igst_amount_in_paise, total_tax_in_paise, total_in_paise,
              payment_status, paid_amount_in_paise, notes, terms_conditions,
              deal_id, contact_id, created_at
       FROM invoices WHERE id = $1`,
      [invoiceId],
      { tenantId }
    );

    if (result.rows.length === 0) return null;

    const invoice = result.rows[0];
    const lineItems = await this.getLineItems(tenantId, invoiceId);

    return { ...invoice, line_items: lineItems };
  }

  async updateInvoiceStatus(
    tenantId: string,
    invoiceId: string,
    status: string
  ) {
    const result = await this.db.query(
      `UPDATE invoices SET status = $1, updated_at = now() WHERE id = $2
       RETURNING id, invoice_number, status, payment_status`,
      [status, invoiceId],
      { tenantId }
    );

    return result.rows[0] || null;
  }

  async recordPayment(
    tenantId: string,
    invoiceId: string,
    data: { amount_in_paise: number; payment_method?: string; transaction_id?: string }
  ) {
    await this.db.query(
      `INSERT INTO invoice_payments (invoice_id, amount_in_paise, payment_method, transaction_id)
       VALUES ($1, $2, $3, $4)`,
      [invoiceId, data.amount_in_paise, data.payment_method || null, data.transaction_id || null],
      { tenantId }
    );

    const invoiceResult = await this.db.query(
      `SELECT total_in_paise, paid_amount_in_paise FROM invoices WHERE id = $1`,
      [invoiceId],
      { tenantId }
    );

    const invoice = invoiceResult.rows[0];
    const newPaidAmount = invoice.paid_amount_in_paise + data.amount_in_paise;
    let paymentStatus = 'unpaid';
    if (newPaidAmount >= invoice.total_in_paise) {
      paymentStatus = 'paid';
    } else if (newPaidAmount > 0) {
      paymentStatus = 'partial';
    }

    const result = await this.db.query(
      `UPDATE invoices
       SET paid_amount_in_paise = paid_amount_in_paise + $1,
           payment_status = $2, updated_at = now()
       WHERE id = $3
       RETURNING paid_amount_in_paise, payment_status`,
      [data.amount_in_paise, paymentStatus, invoiceId],
      { tenantId }
    );

    return result.rows[0];
  }
}
