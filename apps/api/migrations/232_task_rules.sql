-- The rules of a task as in Bitrix24 (TSK-01, 08, 13, 15; docs/TASKS-GAPS.md, part B).

-- Checklists: participants and observers on an item or on a whole list, files on an item, numbering, and as many levels as needed (parent_item_id).
ALTER TABLE task_checklists ADD COLUMN numbered BOOLEAN NOT NULL DEFAULT false, ADD COLUMN helper_ids UUID[] NOT NULL DEFAULT '{}', ADD COLUMN watcher_ids UUID[] NOT NULL DEFAULT '{}';
ALTER TABLE task_checklist_items ADD COLUMN helper_ids UUID[] NOT NULL DEFAULT '{}', ADD COLUMN watcher_ids UUID[] NOT NULL DEFAULT '{}';
UPDATE task_checklist_items SET helper_ids = ARRAY[assignee_id] WHERE assignee_id IS NOT NULL;
ALTER TABLE task_checklist_items DROP COLUMN assignee_id;
ALTER TABLE task_files ADD COLUMN checklist_item_id UUID, ADD FOREIGN KEY (tenant_id, checklist_item_id) REFERENCES task_checklist_items (tenant_id, id) ON DELETE CASCADE;
CREATE INDEX task_files_item ON task_files (checklist_item_id) WHERE checklist_item_id IS NOT NULL;

-- One task for each of several assignees: they share a group and show each other as linked.
ALTER TABLE tasks ADD COLUMN group_key UUID;
CREATE INDEX tasks_group ON tasks (tenant_id, group_key) WHERE group_key IS NOT NULL;

-- A reminder comes in the app or by email.
ALTER TABLE task_reminders ADD COLUMN channel TEXT NOT NULL DEFAULT 'app' CHECK (channel IN ('app', 'email'));
