-- The match keys are written only by the trigger (which runs as the table owner), never by the app role.
REVOKE INSERT, DELETE ON lead_point_keys, contact_point_keys FROM crm_app;
