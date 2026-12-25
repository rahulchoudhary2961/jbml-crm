# CRM UI and QA pass (23 Dec 2026)

Design rules: PRD first, then `designs/screens/`, only the tokens in `apps/web/tailwind.config.js`.

## Found and fixed

| Area | Problem | Fix |
|---|---|---|
| Sign-in | A database timeout was answered with 401, which signed the person out | Only a bad session is a 401; pool waits 10 s, not 2 s |
| Dialogs | After a dialog led to another page (new deal), the new page could not be clicked | The shared dialogs close when their page is left |
| Dialogs | 37 browser `confirm()` pop-ups | One styled confirm dialog, safe choice focused |
| Dialogs | Focus did not start in the first field or return to the button | Fixed in the shared dialog; close is an icon button |
| Controls | Arrow cursor on buttons; weak pressed and keyboard-focus states | Fixed in the base styles and Button |
| Notifications | Links to `/invoices/<id>`, `/contacts/<id>`, `/companies/<id>` led to "not found" | They open the record |
| Lead list | Stage buttons cut off; phones not in +91 form | Stage progress bar with its name; +91 format |
| Narrow screens | Tables widened the whole page; Workflows toolbar and Roles table overflowed | Fixed |
| Invoices, Analytics | "₹0.5 L" for ₹53,100; "1 invoices" | Full rupees below a lakh; correct singular |
| Workflows | Save greyed out with no reason; header unlike other pages | Says what is missing; same header and button |
| New deal | No currency choice | Shown when the company has more than rupees |
| Automation | Switching pipeline with unsaved rules did nothing | Switches after the confirm |
| Automation | The record type for the item rules could not be chosen | Picker added |
| Roles | Loaded for ever when the server could not be reached | Error with Retry |
| Leads, Contacts, Invoices | A role with no view saw "0 leads" | "You don't have access" |
| Lead value filter and sort, rule totals | Amounts in different currencies compared as if the same | Compared in rupees |
| Job queue | `crm_jobs` grew for ever | Done jobs removed after 30 days, failed after 90 |
| Import | A file of a few hundred rows was refused for its size; a wrong or empty file kept the rows of the one before it; a file with only headings could be "imported" | Up to the row limit; the old rows are cleared; refused with the reason |
| Server | One lost database connection stopped the whole API | Only the request using it fails |
| Automation | A "Copy deal" rule on a pipeline's first stage copied its own copies for ever (27 deals in 25 seconds) | No rule or workflow is set off again by its own doing in one go; the history says so |
| Workflows | The same workflow could run twice at once on one record | Refused, and shown as "running now" |
| Workflows | A loop stopped at 50 records and hid what failed | 100 records; says what could not be done and when more matched |
| Workflows | A variable called "first name" was never filled in | Spaces become _, other characters are refused |
| Workflows | `{{today}}` was yesterday's date until 05:30 | India's date |

## What was tested

| Check | Result |
|---|---|
| API tests, after the merge, on the shared database (526) | Two full runs passed; a third failed 3 automation tests, likely because the running API claimed their jobs |
| API tests, on a database copy, one file at a time (526) | 525 passed; 1 timed out on a loaded machine and its file then passed alone (7/7) |
| Report tests on a copy | 23/23 five times in a row |
| Changes made after that full run | Currency, automation, workflow, lead, saved view and pruning files passed (157 tests; automation again after the rule total, 86) |
| Type check, lint | Pass (one older lint warning) |
| Production web build | Pass with `next build --webpack` in a temporary copy (Turbopack does not accept linked `node_modules` there) |
| Screens signed in | 36 at 1280 px and 768 px, 16 at 1024 px: no script errors, overflow fixed |
| Empty company | 34 screens opened |
| Server unreachable | 16 screens; all show a message and Retry after the Roles fix |
| Restricted role | No rows from the API, New buttons hidden, no-access states |
| Limit reached | Pipelines and seats |
| Create in the browser | Lead, deal, contact, task, product, workflow |
| Other actions | Lead delete, bulk delete, restore, search, stage change; deal board drag; Escape and focus return |
| Item rule | Set up on screen; a new deal then made the record-type item |

## Not tested

- Full keyboard-only and screen-reader passes.
- Edit, bulk and drag on contacts, invoices, tasks and catalog.
- Error, no-access and limit states on every screen (only those listed above).

## Still open

- "New invoice" creates a numbered draft at once, so an accidental click uses a number (it stays as cancelled). Decide whether to ask first.
- "Outstanding" and "Total billed" include draft invoices. The PRD does not define either; decide.
- WhatsApp, email, SMS and telephony need provider accounts.

## Pass of 26 Dec 2026

Every workspace and settings screen opened at 1440 px and 390 px in Edge, on a test copy of the database.

| Found | Fix |
|---|---|
| Every screen scrolled sideways on a phone | "Ask AI" hidden on phones, search box can shrink, tab rows scroll, company logo upload wraps |
| Billing failed to hydrate when the signed-in person was already loaded | `useMe` renders as signed out on the first pass, as the server does |

What else was checked, and what was not, is in [PENDING.md](PENDING.md).
