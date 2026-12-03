-- Assignment rules for auto-assigning leads to team members
CREATE TABLE assignment_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  rule_type VARCHAR(20) NOT NULL,  -- 'source', 'round_robin', 'fixed_user'
  is_active BOOLEAN DEFAULT TRUE,
  priority INTEGER DEFAULT 0,  -- Higher priority rules evaluated first

  -- Rule conditions
  source_match VARCHAR(50),  -- for 'source' type: 'website', 'email', 'referral', etc.
  assigned_to_user_id UUID REFERENCES users(id),  -- for 'fixed_user' type
  round_robin_pool TEXT,  -- comma-separated user IDs for 'round_robin' type
  round_robin_index INTEGER DEFAULT 0,  -- current position in round-robin

  created_at TIMESTAMP WITH TIME ZONE DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now()
);

-- RLS: assignment rules are tenant-scoped
ALTER TABLE assignment_rules ENABLE ROW LEVEL SECURITY;

CREATE POLICY "assignment_rules_tenant_isolation" ON assignment_rules
  USING (tenant_id = current_setting('app.tenant_id')::UUID)
  WITH CHECK (tenant_id = current_setting('app.tenant_id')::UUID);

-- Indexes for fast queries
CREATE INDEX idx_assignment_rules_tenant ON assignment_rules(tenant_id);
CREATE INDEX idx_assignment_rules_active ON assignment_rules(tenant_id, is_active);
CREATE INDEX idx_assignment_rules_priority ON assignment_rules(tenant_id, priority DESC);
CREATE INDEX idx_assignment_rules_source ON assignment_rules(tenant_id, source_match);

-- Grant permissions
GRANT SELECT, INSERT, UPDATE, DELETE ON assignment_rules TO crm_app;
