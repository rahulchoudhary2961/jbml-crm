-- Saved views can open the Activities and Calendar layouts (CRM-33), as well as the list and the board.
ALTER TABLE saved_views DROP CONSTRAINT IF EXISTS saved_views_layout_check;
ALTER TABLE saved_views ADD CONSTRAINT saved_views_layout_check CHECK (layout IN ('list', 'board', 'activities', 'calendar'));
