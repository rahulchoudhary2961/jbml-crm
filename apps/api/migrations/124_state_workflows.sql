-- State-based workflows (CRM-46), next to the step-by-step ones: the record sits in one state at a time ("Waiting for review",
-- "Approved"), each state runs its own blocks when it is entered, and is left by a button, a block, an answer or a time limit.
ALTER TABLE workflow_definitions DROP CONSTRAINT workflow_definitions_kind_check;
ALTER TABLE workflow_definitions ADD CONSTRAINT workflow_definitions_kind_check CHECK (kind IN ('sequential', 'states'));
-- [{ id, name, final, steps, buttons: [{ id, label, to, who }], timeout: { amount, unit, to } | null }, ...]; the first one is the start.
ALTER TABLE workflow_definitions ADD COLUMN states JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(states) = 'array');

-- A run keeps the states as they were when it started (NULL: a step-by-step run), where it is, and how often it has moved.
ALTER TABLE workflow_runs ADD COLUMN states_snapshot JSONB CHECK (states_snapshot IS NULL OR jsonb_typeof(states_snapshot) = 'array');
ALTER TABLE workflow_runs ADD COLUMN state TEXT;
ALTER TABLE workflow_runs ADD COLUMN moves INTEGER NOT NULL DEFAULT 0;

-- Each state entered adds its blocks to the run, so a block carries its own definition (NULL: read from the run's steps_snapshot).
ALTER TABLE workflow_run_steps ADD COLUMN def JSONB;
ALTER TABLE workflow_run_steps ADD COLUMN state_name TEXT;
