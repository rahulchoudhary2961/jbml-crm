-- "My company" can be chosen everywhere a quote or invoice is made (CRM-11): a web form that makes quotes names its seller.
-- Empty is the default seller, 'main' the company profile, else the id of one of own_companies. When that company is gone or switched off
-- the form goes on with the default seller, so a client's request is never lost.
ALTER TABLE lead_forms ADD COLUMN seller TEXT CHECK (seller = 'main' OR seller ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
