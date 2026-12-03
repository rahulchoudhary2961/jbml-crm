-- Products table: SKU, HSN/SAC codes, GST rates for invoicing
CREATE TABLE products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  description TEXT,
  sku VARCHAR(50) NOT NULL,
  hsn_sac_code VARCHAR(10),  -- HSN for goods, SAC for services (India)
  gst_rate NUMERIC(5, 2) NOT NULL DEFAULT 0,  -- e.g., 5, 12, 18, 28
  price_in_paise BIGINT NOT NULL,  -- ₹1 = 100 paise, stored as integer
  unit VARCHAR(20) DEFAULT 'piece',
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now()
);

-- RLS: products table is tenant-scoped
ALTER TABLE products ENABLE ROW LEVEL SECURITY;

CREATE POLICY "products_tenant_isolation" ON products
  USING (tenant_id = current_setting('app.tenant_id')::UUID)
  WITH CHECK (tenant_id = current_setting('app.tenant_id')::UUID);

-- Indexes for fast queries
CREATE INDEX idx_products_tenant_id ON products(tenant_id);
CREATE INDEX idx_products_tenant_sku ON products(tenant_id, sku);
CREATE INDEX idx_products_tenant_hsn ON products(tenant_id, hsn_sac_code);
CREATE INDEX idx_products_tenant_active ON products(tenant_id, is_active);
CREATE INDEX idx_products_created_at ON products(tenant_id, created_at DESC);

-- Grant permissions
GRANT SELECT, INSERT, UPDATE, DELETE ON products TO crm_app;
