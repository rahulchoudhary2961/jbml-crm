-- Approvals "in turn" (CRM-46): the task that asks one approver, so it can be closed when they decide, or when the approval ends
-- without them (someone rejected it, or one "any" approver said yes).
ALTER TABLE workflow_approvals ADD COLUMN task_id UUID REFERENCES tasks(id) ON DELETE SET NULL;
