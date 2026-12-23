-- Which custom field changed (CRM-44, CRM-46): a change to a record's custom values is named by field ("custom.cf_…"), besides "custom",
-- so "start when this field changes" and "Track field value change" can listen to one custom field, not to all of them.
CREATE OR REPLACE FUNCTION crm_changed_columns(p_old JSONB, p_new JSONB) RETURNS TEXT[]
LANGUAGE sql IMMUTABLE
AS $$
  SELECT COALESCE(array_agg(k ORDER BY k), '{}') FROM (
    SELECT n.key AS k FROM jsonb_each(p_new) n
     WHERE n.value IS DISTINCT FROM (p_old -> n.key)
       AND n.key NOT IN ('updated_at', 'updated_by', 'attention_at', 'todo_deadlines', 'status_updated_at', 'assigned_at', 'search_vector',
                         'phone_normalized', 'email_lower', 'repeat_kind', 'win_probability')
    UNION ALL
    SELECT 'custom.' || c.key FROM (
      SELECT jsonb_object_keys(CASE WHEN jsonb_typeof(p_new -> 'custom') = 'object' THEN p_new -> 'custom' ELSE '{}'::jsonb END) AS key
      UNION
      SELECT jsonb_object_keys(CASE WHEN jsonb_typeof(p_old -> 'custom') = 'object' THEN p_old -> 'custom' ELSE '{}'::jsonb END)
    ) c
     WHERE (p_new -> 'custom' -> c.key) IS DISTINCT FROM (p_old -> 'custom' -> c.key)
  ) x
$$;
