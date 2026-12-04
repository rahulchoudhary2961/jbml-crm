-- One number per company, document type and financial year (CRM-11).
-- Two requests racing for the same next number now fail instead of duplicating it.
CREATE UNIQUE INDEX IF NOT EXISTS invoices_tenant_type_number
  ON invoices (tenant_id, invoice_type, invoice_number);
