-- A quote or invoice that moves to another of our companies takes that company's next number (CRM-11). If it was sent already, the customer
-- has a paper with the old number: it is kept here and never given to another document.
ALTER TABLE invoices ADD COLUMN former_numbers TEXT[] NOT NULL DEFAULT '{}';
CREATE INDEX invoices_former_numbers ON invoices (tenant_id) WHERE former_numbers <> '{}';
