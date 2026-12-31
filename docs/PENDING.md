# CRM: what is pending

Checked on 26 Dec 2026, branch `feature/tasks-and-fixes`.

## Summary

- The listed CRM features are built and committed, including role switches (ADM-05), the change history page (ADM-05, ADM-10) and hiding and reordering boxes and tabs on record pages (ADM-13).
- Migrations 057, 137, 138 and 139 are applied to the dev database `jbml_crm` (26 Dec 2026).
- API tests: last full run 760 of 761 passed. The one failure (deals funnel, `reports.spec.ts`) comes from the database clock in Docker on this PC, which steps back about 0.1 s now and then, so two quick moves can be stored in the wrong order. That file passes when run again (29 of 29).
- All 92 migrations apply in order to a new Postgres 18 server. API and web type-check and build.
- Web lint reports 55 problems in many screens, mostly "setState in an effect". They do not stop the build.

## 1. Dev database

A backup taken before the migrations is at `../jbml_crm_drafts/jbml_crm-before-137.sql` (the migrations have no undo scripts). The `deploy/` stack has not been rebuilt with this code.

## 2. Checked in the browser (on a test copy)

Every workspace and settings screen at desktop and 390 px width: no page errors and no sideways scrolling. Also: Excel export (contacts, leads, deals, quotes) and import (contacts, catalog; lead preview), quote validity, a file on a to-do, a shared document link opened signed out, several company phones, lead conversion asking for a required deal field, the custom-field filter and new-deal field, the boxes editor and the deal page following it, a role's stage rule, the change history page, billing reloaded repeatedly, tab order and hidden tabs on a custom record type's item, making a deal with products recurring, sort by last activity and the web form filter on leads.

Second pass on 26 Dec 2026: a repeating deal and the "Copy deal" rule with products in USD (CRM-37, CRM-44), a workflow loop with several blocks (CRM-46), conversion report numbers (CRM-43), stopping a bulk action on 451 leads (CRM-25), quote and invoice status rules (CRM-39), keyboard-only use, error, no-access and limit states, and old saved views, layouts, roles and shared links. The bugs found were fixed and checked again, except those in section 3.

## 3. Known gaps

- After some actions keyboard focus goes back to the top of the page: saving roles or form layouts, Won and Lost on a deal, Escape from an inline edit and from the account menu.
- The contact side panel does not take the focus when it opens.
- After a failed load and "Try again", the sidebar can miss the company and user names until the page is reloaded.
- There is no way to reverse a recorded payment, and a payment date in the future is accepted.
- Not checked: a real screen reader, the Activities and Calendar layouts by keyboard, server errors while saving, repeating deals with several missed dates, loops over more than 100 records.

## 4. Clean-up

- [ ] Delete the test companies "ZZ QA Throwaway" and "ZZ QA lead" from `jbml_crm`
- [x] Test database `jbml_crm_qa` dropped
- [ ] Push the branch (after the owner says yes)
- `.gitignore`, `package.json`, `package-lock.json` and `neon.ts` (Neon set-up) are not committed.

## 5. Needed from the owner

1. **"Outstanding" and "Total billed":** should they include draft invoices? They do today.
2. **"New invoice":** should it ask first? Today one click uses up an invoice number.
3. **Push** the branch: yes or no?
4. **Provider accounts** for WhatsApp, email, SMS and calling. The screens exist, but real messages and calls need these accounts. Callback forms and Facebook lead ads wait for providers too.
5. **The "Won" stage in the first Sales pipeline:** it is an ordinary stage, so moving a deal there leaves it open; only the Won button closes it. Newer pipelines do not have it. Keep, rename or remove it?
6. **Catalog:** anyone in the company can add products, whatever their role. Should a role decide that?

## 6. Not planned now

- Price lists (CRM-10), e-invoice (CRM-12), marketing (CRM-16), custom report builder (CRM-18), discount approval (CRM-19), IndiaMART leads (CRM-02).
- Access to CRM records by department. Departments exist now (ADM-07), but only tasks use them.

## 7. Departments (31 Dec 2026)

- Who may edit departments is a role switch (ADM-07), off by default. Apply migration 144 to any other database, including the `deploy/` stack, with the new build.
- The chart view in the design (screen 18) is not built; the screen shows a list.
- PDFs that keep the design of an uploaded Word template: they use the standard layout.
