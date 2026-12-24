# CRM: what is pending

Checked on 24 Dec 2026, branch `feature/tasks-and-fixes`, last commit `95d2f52`.

## Summary

Last checked 24 Dec 2026 (after the fixes in section 3), branch `feature/tasks-and-fixes`, last commit `95d2f52`.

- Most of the 15 features have code, but it is **not yet reviewed, checked in the browser or committed**.
- 3 things are not finished: tabs and boxes on record pages (not started), role switches (partly written), change history page (draft).
- API tests: 716 in total. Full run: 4 fail, all in files that pass when run alone (see section 3).
- Fixed in this pass: a privacy leak in import errors, automation skipping a stage's required field, a real task-numbering bug (approval tasks could take a number already in use), and several test bugs.
- Type checks pass; lint has one old warning.
- Owner decisions and provider accounts are needed (section 6).

## 1. Written, still to review, check in the browser and commit

| # | Feature | IDs | What is left |
|---|---|---|---|
| 1 | Repeating deals carry their products and currency; so does "Copy deal" | CRM-37, CRM-44 | Review, browser check |
| 2 | Export to Excel on lists, and import from Excel | CRM-34, CRM-01, CRM-08, CRM-09 | Import a real .xlsx through each screen |
| 3 | Filter by custom fields on deals, contacts, companies, quotes, invoices | CRM-34 | Review, browser check |
| 4 | Contact import: custom fields, second phone and email | CRM-08, CRM-28 | 1 failing test |
| 5 | Several phones and emails for a company | CRM-28 | Review, browser check |
| 6 | Files on calls, meetings and to-dos | CRM-31 | Review, browser check |
| 7 | Workflow loops can hold tasks, field changes and other blocks | CRM-46 | 5 failing tests |
| 8 | Lead conversion asks for the deal's required custom fields | CRM-05, ADM-13 | Review, browser check |
| 9 | Change column order; custom fields as columns | CRM-34 | Column order is committed. Review the use on each list |
| 10 | Default validity for quotes (Settings → CRM settings) | CRM-39 | Review, browser check |
| 11 | Proper page for a shared document link | CRM-40 | Review, browser check, open it signed out |
| 12 | Conversion report counts leads added directly as won or lost | CRM-43 | 2 failing tests |
| 13 | New deal, quote and invoice forms follow the form layout | ADM-13 | Review, browser check |
| 14 | Leads: filter by web form, sort by last activity, stop a bulk action | CRM-25, CRM-34 | 1 failing test |
| 15 | Stricter rules when a quote or invoice status changes | CRM-39 | One test failed once, then passed. Find out why |

## 2. Not finished

| # | Feature | IDs | State |
|---|---|---|---|
| 16 | Hide and reorder tabs and boxes on record pages | ADM-13 | Not started |
| 17 | Role switches: move to stage, edit as observer, own form layout, manage automation per kind of record, permissions per stage | ADM-05 | Database files 137 and 138 are written but not applied. The API and screen changes are drafts outside the project |
| 18 | Change history page, for the right "See the full change history" | ADM-05, ADM-10 | Draft outside the project |

The drafts for 17 and 18 are in a temporary folder that a restart or cleanup can delete:
`C:\Users\Admin\AppData\Local\Temp\claude\b19cbfc3440521eb\83452ee7-acf0-426d-97b2-4482e59099a6\scratchpad\team\roles`

## 3. Failing tests

**Fixed and passing when run alone:** contact import privacy message; automation stage rule (`systemStages`); lead bulk task (test hook bug); quote and invoice numbers too long for their column (test data); workflow tests moving records to the bin (test set the system role for that step); workflow approval and task numbers (product bug: `task_counters` now used by every task path, through `apps/api/src/tasks/task-number.ts`); report funnel tests (each test starts with no other leads of its owner).

**Still open:**
- `workflows-blocks.spec.ts`: none known after the fixes above (32 of 32 when run alone).

**Full run, 4 fail; each file passes alone on every run (3 runs each):**
- `repeat-sales.spec.ts`: 3 checks about which contact an enquiry links to (ordering by time, and a check that a contact is not linked).
- `reports.spec.ts`: one funnel check ("deals moved through the service", a count of 2 instead of 3).
These look like files affecting each other on the shared test database, and time order. Fix: give each file its own data and avoid relying on the order of times.

**Test-database hygiene (done 24 Dec):** the test copy held two 10,000-lead tenants (`ZZ Roles Perf` from a temporary timing spec, and `Reports Big` left by a failed clean-up) that slowed every query. Removed from `jbml_crm_qa` only. Note: the large-data test's clean-up can fail and leave rows behind; it should be made safe.

## 4. Checks not done yet

- [ ] Browser check of every screen in section 1, on desktop and phone widths
- [ ] Edit, bulk actions and drag on Contacts, Invoices, Tasks and Catalog
- [ ] Keyboard-only and screen-reader use
- [ ] Error, no-access and limit messages on the remaining screens
- [ ] All database migrations, in order, on an empty database
- [ ] Full test run with no failures
- [ ] Production build
- [ ] Old saved views, form layouts and shared links still work

## 5. Database and clean-up

- Migrations 126, 128, 130, 132, 133, 134, 135 and 136 are **already applied to `jbml_crm`**, but their files are not committed. They have no undo scripts.
- **Do not run `scripts/migrate.mjs` yet.** It would also apply 137 and 138, which are not tested.
- [ ] Delete the test companies "ZZ QA Throwaway" and "ZZ QA lead" from `jbml_crm`
- [ ] Drop the test database `jbml_crm_qa`
- [ ] Remove `apps/api/test/zz-roles-perf.spec.ts` (temporary) and `bash.exe.stackdump`
- [ ] Update `CRM-PLAN.md`, `CRM-COVERAGE.md`, `UI-QA-PLAN.md` and `ROADMAP.md`
- [ ] Push the branch (after the owner says yes)

## 6. Needed from the owner

1. **Uncommitted work:** keep and finish it, or discard it? Recommended: keep.
2. **"Outstanding" and "Total billed":** should they include draft invoices? They do today.
3. **"New invoice":** should it ask first? Today one click uses up an invoice number.
4. **Push** the branch: yes or no?
5. **Provider accounts** for WhatsApp, email, SMS and calling. The screens exist, but real messages and calls need these accounts. Callback forms and Facebook lead ads wait for providers too.

## 7. Not planned now

- Price lists (CRM-10), e-invoice (CRM-12), marketing (CRM-16), custom report builder (CRM-18), discount approval (CRM-19), IndiaMART leads (CRM-02).
- Access by department: the app has no departments yet (ADM-07).
- PDFs that keep the design of an uploaded Word template: they use the standard layout.

## Suggested order

1. Fix the two "fix first" tests, then the other eight.
2. Review, check and commit items 1 to 15, one at a time.
3. Finish items 16 to 18.
4. Do the checks in section 4, then the clean-up in section 5.
