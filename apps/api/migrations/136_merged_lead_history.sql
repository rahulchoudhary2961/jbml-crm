-- CRM-43: merging leads moves the history of the removed ones to the lead that is kept. Those lines tell another lead's
-- story, so the reports must not read them as moves of the kept lead. Each line now remembers the lead it was written for.
ALTER TABLE lead_activities ADD COLUMN IF NOT EXISTS merged_from UUID;
COMMENT ON COLUMN lead_activities.merged_from IS 'The lead this line was written for, when that lead was merged into another; null otherwise.';

CREATE OR REPLACE FUNCTION crm_lead_line_moved() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.merged_from := COALESCE(OLD.merged_from, OLD.lead_id);
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS lead_activities_moved ON lead_activities;
CREATE TRIGGER lead_activities_moved BEFORE UPDATE OF lead_id ON lead_activities
  FOR EACH ROW WHEN (OLD.lead_id IS DISTINCT FROM NEW.lead_id) EXECUTE FUNCTION crm_lead_line_moved();
