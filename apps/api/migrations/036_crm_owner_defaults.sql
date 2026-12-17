-- A new contact or company belongs to whoever creates it (ADM-05: "own" needs a responsible person).
ALTER TABLE contacts ALTER COLUMN owner_id SET DEFAULT crm_uid();
ALTER TABLE companies ALTER COLUMN owner_id SET DEFAULT crm_uid();
