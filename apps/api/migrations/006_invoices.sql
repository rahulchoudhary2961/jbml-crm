-- Invoices table: Quotes and Invoices with GST compliance
CREATE TABLE invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  deal_id UUID REFERENCES deals(id),
  contact_id UUID REFERENCES contacts(id),
  invoice_type VARCHAR(20) NOT NULL DEFAULT 'invoice',  -- 'quote' or 'invoice'
  invoice_number VARCHAR(16) NOT NULL,  -- consecutive, max 16 chars per PRD
  invoice_date DATE NOT NULL DEFAULT CURRENT_DATE,
  due_date DATE,
  financial_year VARCHAR(9) NOT NULL,  -- e.g., '2024-25' (Apr-Mar in India)
  place_of_supply VARCHAR(2),  -- State code for GST: use IGST for different state, CGST+SGST for same

  -- Amounts (all in paise for integer math)
  subtotal_in_paise BIGINT NOT NULL DEFAULT 0,  -- sum of line items
  cgst_amount_in_paise BIGINT NOT NULL DEFAULT 0,  -- Central GST (same state)
  sgst_amount_in_paise BIGINT NOT NULL DEFAULT 0,  -- State GST (same state)
  igst_amount_in_paise BIGINT NOT NULL DEFAULT 0,  -- Integrated GST (inter-state)
  total_tax_in_paise BIGINT NOT NULL DEFAULT 0,  -- cgst + sgst OR igst
  total_in_paise BIGINT NOT NULL DEFAULT 0,  -- subtotal + total_tax

  -- Payment tracking
  paid_amount_in_paise BIGINT NOT NULL DEFAULT 0,
  payment_status VARCHAR(20) DEFAULT 'unpaid',  -- 'unpaid', 'partial', 'paid'
  payment_link VARCHAR(255),  -- Razorpay or similar

  -- Status
  status VARCHAR(20) DEFAULT 'draft',  -- 'draft', 'sent', 'viewed', 'accepted', 'rejected', 'paid', 'overdue'

  -- Metadata
  notes TEXT,
  terms_conditions TEXT,
  owner_id UUID,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now()
);

-- Invoice line items
CREATE TABLE invoice_line_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  product_id UUID REFERENCES products(id),
  description VARCHAR(255) NOT NULL,
  quantity NUMERIC(10, 2) NOT NULL,
  unit_price_in_paise BIGINT NOT NULL,  -- price per unit
  gst_rate NUMERIC(5, 2) NOT NULL DEFAULT 0,
  line_total_in_paise BIGINT NOT NULL,  -- quantity * unit_price (before tax)
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now()
);

-- Payment records (for tracking partial payments)
CREATE TABLE invoice_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  amount_in_paise BIGINT NOT NULL,
  payment_method VARCHAR(50),  -- 'upi', 'card', 'net_banking', 'nach', 'cash'
  transaction_id VARCHAR(255),
  paid_at TIMESTAMP WITH TIME ZONE DEFAULT now(),
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now()
);

-- RLS: all invoice tables are tenant-scoped
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_line_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_payments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "invoices_tenant_isolation" ON invoices
  USING (tenant_id = current_setting('app.tenant_id')::UUID)
  WITH CHECK (tenant_id = current_setting('app.tenant_id')::UUID);

CREATE POLICY "line_items_via_invoices" ON invoice_line_items
  USING (invoice_id IN (
    SELECT id FROM invoices WHERE tenant_id = current_setting('app.tenant_id')::UUID
  ))
  WITH CHECK (invoice_id IN (
    SELECT id FROM invoices WHERE tenant_id = current_setting('app.tenant_id')::UUID
  ));

CREATE POLICY "payments_via_invoices" ON invoice_payments
  USING (invoice_id IN (
    SELECT id FROM invoices WHERE tenant_id = current_setting('app.tenant_id')::UUID
  ))
  WITH CHECK (invoice_id IN (
    SELECT id FROM invoices WHERE tenant_id = current_setting('app.tenant_id')::UUID
  ));

-- Indexes for fast queries
CREATE INDEX idx_invoices_tenant_id ON invoices(tenant_id);
CREATE INDEX idx_invoices_number ON invoices(tenant_id, invoice_number);
CREATE INDEX idx_invoices_financial_year ON invoices(tenant_id, financial_year);
CREATE INDEX idx_invoices_deal_id ON invoices(tenant_id, deal_id);
CREATE INDEX idx_invoices_contact_id ON invoices(tenant_id, contact_id);
CREATE INDEX idx_invoices_status ON invoices(tenant_id, status);
CREATE INDEX idx_invoices_created_at ON invoices(tenant_id, created_at DESC);
CREATE INDEX idx_line_items_invoice ON invoice_line_items(invoice_id);
CREATE INDEX idx_payments_invoice ON invoice_payments(invoice_id);

-- Grant permissions
GRANT SELECT, INSERT, UPDATE, DELETE ON invoices TO crm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON invoice_line_items TO crm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON invoice_payments TO crm_app;
