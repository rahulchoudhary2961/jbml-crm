# CRM UI and QA pass

Goal: every built CRM screen behaves like professional software and every action on it has been tried.
Design rules stay the same: PRD first, then `designs/screens/`, only the tokens in `apps/web/tailwind.config.js`.

## Order of work

1. **Baseline crawl** of every route at 1280 and 768 px: screenshots, console errors, failed requests, overflow, unnamed or unlabelled controls.
2. **Shared layer:** Button, Input, Select, Tabs, TableRow, Modal, menus, confirm dialog, toast, empty/error/no-access states. Hover, pressed, focus-visible, disabled and loading on every control.
3. **Screen by screen:** leads, deals, contacts/companies, invoices, catalog, tasks, board, analytics, recycle bin, messenger, contact center, settings. Automation, workflows, record types and roles after their branches merge.
4. **Behaviour:** create, edit, delete, restore, filter, bulk, drag, reload to confirm it persisted; the six states; a restricted user; keyboard only.
5. **Merge** `agent/crm-integration` and `agent/crm-46-workflows`, then give their screens the same pass.
6. **Gaps:** currency in new deal/lead dialogs, value filters across currencies, `crm_jobs` pruning.

Needs outside accounts, so not done here: real WhatsApp, email, SMS and telephony providers.

## Findings

## Test matrix
