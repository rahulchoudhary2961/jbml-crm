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

## What was tested

| Check | Result |
|---|---|
| API tests (526) | All passed in two full runs after the merge. Later runs on a busy machine (CPU 100%) had database connection timeouts in different tests each time |
| Type check, lint, production web build | Pass (one older lint warning) |
| Every screen opened signed in, 1280 px | 36 screens, no script errors |
| Every screen opened, 768 px | Done; the Workflows overflow it found is fixed |
| Create in the browser | Lead, deal, contact, task, product, workflow |
| Delete in the browser | Lead: confirm, cancel, delete, gone after reload |
| New deal dialog | Empty form is not submitted; deal page works after create and after Back |

## Not tested

- The six screen states on every screen (no access, limit reached and error were not forced).
- A restricted role in the browser (the database rules have API tests).
- Keyboard-only and screen-reader passes over whole screens.
- Edit, drag, bulk and filter actions by hand on most screens.
- 1024 px width.

## Still open

- "New invoice" creates a numbered draft at once, so an accidental click uses a number (it stays as cancelled). Decide whether to ask first.
- State-based workflows; approval "in turn" behaves like "all"; custom fields in workflow conditions.
- Automation screen: no record-type picker for the item rules.
- Value filters compare amounts across currencies without converting.
- `crm_jobs` is never pruned.
- WhatsApp, email, SMS and telephony need provider accounts.
