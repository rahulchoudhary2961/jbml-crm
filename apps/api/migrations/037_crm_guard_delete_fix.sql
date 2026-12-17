-- The delete guard must not look at invoice_type on tables that do not have it.
CREATE OR REPLACE FUNCTION crm_guard_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_entity TEXT;
  v_level TEXT;
  v_ok BOOLEAN;
BEGIN
  IF NEW.deleted_at IS NULL OR OLD.deleted_at IS NOT NULL THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'leads' THEN v_entity := 'lead';
  ELSIF TG_TABLE_NAME = 'deals' THEN v_entity := 'deal';
  ELSIF TG_TABLE_NAME = 'contacts' THEN v_entity := 'contact';
  ELSIF TG_TABLE_NAME = 'companies' THEN v_entity := 'company';
  ELSE v_entity := CASE WHEN to_jsonb(NEW) ->> 'invoice_type' = 'quote' THEN 'quote' ELSE 'invoice' END;
  END IF;
  v_level := crm_level(v_entity, 'delete');
  v_ok := CASE v_level
    WHEN 'all' THEN true
    WHEN 'shared' THEN OLD.owner_id = crm_uid() OR OLD.visible_to_all
    WHEN 'own' THEN OLD.owner_id = crm_uid()
    ELSE false END;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'You do not have permission to delete this' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
