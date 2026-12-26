-- What a role may do with the product catalogue and with prices on records (CRM-09, ADM-05), after Bitrix24's catalogue access permissions.
-- They are yes-or-no rights in crm_roles.rights, beside "purchase_price":
--   catalog_view, catalog_create, catalog_edit, catalog_delete, catalog_price (the selling price in the catalogue), catalog_import,
--   catalog_export, catalog_crm_price (another price on a lead, deal, item, quote or invoice than the catalogue's), catalog_discount.
--
-- * Until now everybody could do all of this, so every role that exists, custom ones too, gets all nine: nobody loses anything.
-- * A role made from now on gets the usual answers when nothing else is said: Administrator and Sales manager all nine, any other role what
--   a seller needs (see the catalogue, set a price and give a discount on a record). The trigger fills only rights that are not named, so
--   the function that makes a company's starting roles, and copies of a role, stay as they are.
-- * The catalogue itself is guarded here, by row security and a trigger, as records are. Prices and discounts on record lines are checked by
--   the API where a person sets them; copies the system makes of existing lines are not a price somebody set, and pass.

UPDATE crm_roles SET rights = '{"catalog_view":true,"catalog_create":true,"catalog_edit":true,"catalog_delete":true,"catalog_price":true,"catalog_import":true,"catalog_export":true,"catalog_crm_price":true,"catalog_discount":true}'::jsonb || rights;

CREATE OR REPLACE FUNCTION crm_roles_catalog_defaults() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.rights := CASE WHEN NEW.system_key IN ('administrator', 'sales_manager')
    THEN '{"catalog_view":true,"catalog_create":true,"catalog_edit":true,"catalog_delete":true,"catalog_price":true,"catalog_import":true,"catalog_export":true,"catalog_crm_price":true,"catalog_discount":true}'::jsonb
    ELSE '{"catalog_view":true,"catalog_crm_price":true,"catalog_discount":true}'::jsonb END || COALESCE(NEW.rights, '{}'::jsonb);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS crm_roles_catalog_defaults ON crm_roles;
CREATE TRIGGER crm_roles_catalog_defaults BEFORE INSERT ON crm_roles FOR EACH ROW EXECUTE FUNCTION crm_roles_catalog_defaults();

-- The catalogue: seen only with the right to view it, added to and removed from with theirs. The right is looked up once per statement.
CREATE POLICY products_right_view ON products AS RESTRICTIVE FOR SELECT USING ((SELECT crm_right('catalog_view')));
CREATE POLICY products_right_create ON products AS RESTRICTIVE FOR INSERT WITH CHECK ((SELECT crm_right('catalog_create')));
CREATE POLICY products_right_delete ON products AS RESTRICTIVE FOR DELETE USING ((SELECT crm_right('catalog_delete')));

-- A change is judged by what changed: taking a product off (is_active) is deleting, the selling price has its own right, and the
-- purchase price has had one since 076. Work of the system and of scripts (nobody signed in) passes.
CREATE OR REPLACE FUNCTION crm_guard_product() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NULLIF(current_setting('app.user_id', true), '') IS NULL OR current_setting('app.system', true) = 'on' THEN RETURN NEW; END IF;
  IF OLD.is_active AND NEW.is_active IS NOT TRUE AND NOT crm_right('catalog_delete') THEN
    RAISE EXCEPTION 'You do not have permission to delete products' USING ERRCODE = '42501';
  END IF;
  IF NEW.price_in_paise IS DISTINCT FROM OLD.price_in_paise AND NOT crm_right('catalog_price') THEN
    RAISE EXCEPTION 'You do not have permission to change the selling price of products' USING ERRCODE = '42501';
  END IF;
  IF NEW.purchase_price_in_paise IS DISTINCT FROM OLD.purchase_price_in_paise AND NOT crm_right('purchase_price') THEN
    RAISE EXCEPTION 'You do not have permission to set the purchase price' USING ERRCODE = '42501';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['price_in_paise', 'purchase_price_in_paise', 'updated_at', 'is_active'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['price_in_paise', 'purchase_price_in_paise', 'updated_at', 'is_active'])
     OR (NEW.is_active AND OLD.is_active IS NOT TRUE) THEN
    IF NOT crm_right('catalog_edit') THEN
      RAISE EXCEPTION 'You do not have permission to edit products' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION crm_guard_product() FROM PUBLIC;
DROP TRIGGER IF EXISTS products_guard ON products;
CREATE TRIGGER products_guard BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION crm_guard_product();
