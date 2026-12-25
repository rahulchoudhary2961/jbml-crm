# CRM: what is pending

Checked on 26 Dec 2026, branch `feature/tasks-and-fixes`.

## Summary

- The listed CRM features are built and committed, including role switches (ADM-05), the change history page (ADM-05, ADM-10) and hiding and reordering boxes and tabs on record pages (ADM-13).
- **The dev database `jbml_crm` still needs migrations 057, 137, 138 and 139.** The new code does not work without them. See below.
- API tests: last full run with three workers, 754 tests: 720 passed, 2 failed, 32 skipped after a failed set-up. The failures were connection timeouts; the files affected passed when run one at a time (115 of 115). Four tests added after that run pass with their files.
- All 92 migrations apply in order to a new Postgres 18 server. API and web type-check and build.
- Web lint reports 56 problems in many screens, mostly "setState in an effect". They do not stop the build.

## 1. Before using the app on the dev database

Back it up, then apply the migrations (they have no undo scripts). In PowerShell; the second part runs only if the backup worked:

```powershell
docker exec jbml_postgres pg_dump -U postgres -f /tmp/jbml_crm.sql jbml_crm
if ($?) { docker cp jbml_postgres:/tmp/jbml_crm.sql .\jbml_crm-backup.sql }
if ($?) { $env:MIGRATION_DATABASE_URL = 'postgresql://postgres:postgres@localhost:5433/jbml_crm'; npm run migrate -w apps/api }
```

The `deploy/` stack has not been rebuilt with this code.

## 2. Checked in the browser (on a test copy)

Every workspace and settings screen at desktop and 390 px width: no page errors and no sideways scrolling. Also: Excel export (contacts, leads, deals, quotes) and import (contacts, catalog; lead preview), quote validity, a file on a to-do, a shared document link opened signed out, several company phones, lead conversion asking for a required deal field, the custom-field filter and new-deal field, the boxes editor and the deal page following it, a role's stage rule, the change history page, billing reloaded repeatedly, tab order and hidden tabs on a custom record type's item, making a deal with products recurring, sort by last activity and the web form filter on leads.

## 3. Not checked in the browser (covered by API tests only)

- Running a repeating deal, and the "Copy deal" rule, with products and currency (CRM-37, CRM-44)
- Running a workflow loop with other blocks inside (CRM-46)
- Conversion report numbers for leads added as won or lost (CRM-43)
- Stopping a long bulk action (CRM-25)
- Quote and invoice status rules (CRM-39)
- Also not done: keyboard-only and screen-reader use; error and limit states; old saved views, form layouts and shared links against the new code

## 4. Clean-up

- [ ] Delete the test companies "ZZ QA Throwaway" and "ZZ QA lead" from `jbml_crm`
- [ ] Drop the test database `jbml_crm_qa`
- [ ] Push the branch (after the owner says yes)
- `.gitignore`, `package.json`, `package-lock.json` and `neon.ts` (Neon set-up) are not committed.

## 5. Needed from the owner

1. **"Outstanding" and "Total billed":** should they include draft invoices? They do today.
2. **"New invoice":** should it ask first? Today one click uses up an invoice number.
3. **Push** the branch: yes or no?
4. **Provider accounts** for WhatsApp, email, SMS and calling. The screens exist, but real messages and calls need these accounts. Callback forms and Facebook lead ads wait for providers too.

## 6. Not planned now

- Price lists (CRM-10), e-invoice (CRM-12), marketing (CRM-16), custom report builder (CRM-18), discount approval (CRM-19), IndiaMART leads (CRM-02).
- Access by department: the app has no departments yet (ADM-07).
- PDFs that keep the design of an uploaded Word template: they use the standard layout.
