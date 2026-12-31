-- Who may change departments (ADM-07): owners and admins, and roles with the "departments_edit" switch.
-- Task settings, made in the same place in 140, stay with owners and admins.
DO $do$
DECLARE
  t TEXT;
  may CONSTANT TEXT := $q$task_right('departments_edit', false)$q$;
BEGIN
  FOREACH t IN ARRAY ARRAY['departments', 'department_members'] LOOP
    EXECUTE format('DROP POLICY %I ON %I', t || '_ins', t);
    EXECUTE format('DROP POLICY %I ON %I', t || '_upd', t);
    EXECUTE format('DROP POLICY %I ON %I', t || '_del', t);
    EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR INSERT WITH CHECK (%s)', t || '_ins', t, may);
    EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR UPDATE USING (%s)', t || '_upd', t, may);
    EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR DELETE USING (%s)', t || '_del', t, may);
  END LOOP;
END $do$;
