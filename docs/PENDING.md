# CRM: what is pending

Checked on 26 Dec 2026, branch `feature/crm-docs-parity` (not merged yet).

## Summary

- Every Bitrix24 CRM document the owner gave was compared with our CRM. What was missing is built, except what needs an outside account and what is left out on purpose. [CRM-COVERAGE.md](CRM-COVERAGE.md) lists it document by document.
- Migrations 180 to 185, 190, 191, 200 to 204 and 210 to 214 are new. They are applied to the test copy only; `jbml_crm` stands at 139. All 110 migrations apply in order to a new Postgres 18 server, to a copy of `jbml_crm`, and to a copy of it together with 140 to 143 of the tasks branch.
- API tests: last full run 949 of 949 passed, in 90 files (26 Dec 2026).
- API and web type-check and build. Web lint reports 59 problems, 4 more than before this work, mostly "setState in an effect". They do not stop the build.

## 1. Dev database

A backup taken before the migrations is at `../jbml_crm_drafts/jbml_crm-before-137.sql` (the migrations have no undo scripts). The `deploy/` stack has not been rebuilt with this code.

## 2. Checked in the browser (on a test copy)

Every workspace and settings screen at desktop and 390 px width: no page errors and no sideways scrolling. Also: Excel export (contacts, leads, deals, quotes) and import (contacts, catalog; lead preview), quote validity, a file on a to-do, a shared document link opened signed out, several company phones, lead conversion asking for a required deal field, the custom-field filter and new-deal field, the boxes editor and the deal page following it, a role's stage rule, the change history page, billing reloaded repeatedly, tab order and hidden tabs on a custom record type's item, making a deal with products recurring, sort by last activity and the web form filter on leads.

Second pass on 26 Dec 2026: a repeating deal and the "Copy deal" rule with products in USD (CRM-37, CRM-44), a workflow loop with several blocks (CRM-46), conversion report numbers (CRM-43), stopping a bulk action on 451 leads (CRM-25), quote and invoice status rules (CRM-39), keyboard-only use, error, no-access and limit states, and old saved views, layouts, roles and shared links. The bugs found were fixed and checked again, except those in section 3.

Third pass on 26 Dec 2026, for the document work: every CRM and settings page as owner at desktop and 390 px, and as a person with only the Employee role. Also clicked through: a product with its own field, the product layout, importing invoices with a wrong row, a new client made inside a deal, a deal from a quote, merging two deals, the restart-rules question, the sales plan, the tunnel form, ready-made web forms, quick add on the board and the observers window. Not clicked through: saving a tunnel, sending a personalised form, and merging contacts and companies (these have API tests).

## 3. Known gaps

- After some actions keyboard focus goes back to the top of the page: saving roles or form layouts, Won and Lost on a deal, Escape from an inline edit and from the account menu.
- The contact side panel does not take the focus when it opens.
- After a failed load and "Try again", the sidebar can miss the company and user names until the page is reloaded.
- There is no way to reverse a recorded payment, and a payment date in the future is accepted.
- Not checked: a real screen reader, the Activities and Calendar layouts by keyboard, server errors while saving, repeating deals with several missed dates, loops over more than 100 records.
- From the Bitrix24 guides, not built yet: merging quotes and own record types, ticking cards on a board for a group action, and choosing the columns of the product table.

## 4. Clean-up

- [ ] Delete the test companies "ZZ QA Throwaway" and "ZZ QA lead" from `jbml_crm`
- [x] Test database `jbml_crm_qa` dropped
- [ ] Push the branch (after the owner says yes)
- `.gitignore`, `package.json`, `package-lock.json` and `neon.ts` (Neon set-up) are not committed.

## 5. Needed from the owner

1. **Merge** `feature/crm-docs-parity` into the main work once the tasks work is finished: yes or no? A trial merge has conflicts in three files (`access.service.ts`, `body-limits.ts`, `custom-fields.service.ts`), where both branches added lines. It also needs a backup and the new migrations on `jbml_crm`.
2. **Push** the branches: yes or no?
3. **"Outstanding" and "Total billed":** should they include draft invoices? They do today, so imported invoices count at once.
4. **Outside accounts** for WhatsApp, email, SMS, calling, online payments and e-signature. The rules that need them are listed but cannot be switched on.
5. **The "Won" stage in the first Sales pipeline:** it is an ordinary stage, so a deal there stays open. Pipelines now end in real "Deal won" and "Deal lost" stages. Keep, rename or remove the old one?

## 6. Not planned now

- Price lists (CRM-10), e-invoice (CRM-12), marketing (CRM-16), custom report builder (CRM-18), discount approval (CRM-19), IndiaMART leads (CRM-02).
- Access to CRM records by department. Departments exist now (ADM-07), but only tasks use them.

## 7. Departments (31 Dec 2026)

- Who may edit departments is a role switch (ADM-07), off by default. Apply migration 144 to any other database, including the `deploy/` stack, with the new build.
- The chart view in the design (screen 18) is not built; the screen shows a list.
- PDFs that keep the design of an uploaded Word template: they use the standard layout.
