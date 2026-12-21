-- A deal's amount (deals.value) and a lead's expected value (leads.expected_value) follow the products' total until someone types
-- an amount by hand (CRM-09). Done here, not in each service, so every way of setting an amount (the form, inline edit, bulk edit,
-- an import, a merge, a conversion) counts as "set by hand". The products service says "this change is the products' own" by
-- setting app.products_sync for the transaction.

CREATE OR REPLACE FUNCTION crm_value_manual() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_TABLE_NAME = 'deals' THEN
    IF current_setting('app.products_sync', true) = 'on' THEN RETURN NEW; END IF;
    IF TG_OP = 'INSERT' THEN
      IF COALESCE(NEW.value, 0) > 0 THEN NEW.value_manual := true; END IF;
    ELSIF NEW.value IS DISTINCT FROM OLD.value THEN
      NEW.value_manual := true;
    END IF;
  ELSE
    IF current_setting('app.products_sync', true) = 'on' THEN RETURN NEW; END IF;
    IF TG_OP = 'INSERT' THEN
      IF COALESCE(NEW.expected_value, 0) > 0 THEN NEW.expected_value_manual := true; END IF;
    ELSIF NEW.expected_value IS DISTINCT FROM OLD.expected_value THEN
      NEW.expected_value_manual := true;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS deals_value_manual_ins ON deals;
CREATE TRIGGER deals_value_manual_ins BEFORE INSERT ON deals FOR EACH ROW EXECUTE FUNCTION crm_value_manual();
DROP TRIGGER IF EXISTS deals_value_manual_upd ON deals;
CREATE TRIGGER deals_value_manual_upd BEFORE UPDATE OF value ON deals FOR EACH ROW EXECUTE FUNCTION crm_value_manual();
DROP TRIGGER IF EXISTS leads_value_manual_ins ON leads;
CREATE TRIGGER leads_value_manual_ins BEFORE INSERT ON leads FOR EACH ROW EXECUTE FUNCTION crm_value_manual();
DROP TRIGGER IF EXISTS leads_value_manual_upd ON leads;
CREATE TRIGGER leads_value_manual_upd BEFORE UPDATE OF expected_value ON leads FOR EACH ROW EXECUTE FUNCTION crm_value_manual();
