-- A form made the old way (or by the old screen) has the four classic fields; new forms are written by the builder with their own.
ALTER TABLE lead_forms ALTER COLUMN fields SET DEFAULT '[
  {"key":"lead.name","label":"Your name","required":true,"multiple":false,"default":"","hint":"","show":null},
  {"key":"lead.phones","label":"Mobile number","required":false,"multiple":false,"default":"","hint":"98765 43210","show":null},
  {"key":"lead.emails","label":"Email","required":false,"multiple":false,"default":"","hint":"","show":null},
  {"key":"lead.notes","label":"How can we help?","required":false,"multiple":false,"default":"","hint":"","show":null}
]'::jsonb;
UPDATE lead_forms SET fields = DEFAULT WHERE legacy AND fields = '[]'::jsonb;
