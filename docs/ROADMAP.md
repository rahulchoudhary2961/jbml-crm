# Roadmap to launch

Written 3 Dec 2026. Scope and stack come from [ARCHITECTURE.md](ARCHITECTURE.md); requirement IDs come from [PRD.md](PRD.md). Update the status column as work lands.

## Where we are

**Monorepo structure:** apps/web (Next.js), apps/api (NestJS), packages/shared. 
**Database:** Postgres 18 with tenant isolation via row-level security (RLS). Docker Compose runs locally on port 5433.
**API skeleton:** Auth (sign-up, sign-in), Leads (CRUD), database connection pooling with tenant context.
**Web app:** Screens built from designs on sample data. Ready to wire to API once sign-up/sign-in pages exist.

| Screen | Route | Requirement IDs | State |
|---|---|---|---|
| Workspace layout (sidebar, top bar) | all | COL-12, COL-13 | Built on real data: Ctrl K search across people, leads, contacts, companies, deals, tasks, invoices and messages (RLS-filtered); notification bell; profile menu with company switcher and sign-out; real seats and unread chat badge |
| Leads | `/leads`, `/f/[key]`, `/settings/assignment` | CRM-01, CRM-03, CRM-04, CRM-05, CRM-20 to CRM-26 | Built on real data. **Row menu and group actions (CRM-25, CRM-26, 16 Dec 2026):** a menu on each row (open, copy, convert, do not contact, delete); convert to any mix of contact, company and deal; convert many, merge selected, create a task for each, add observers; observers hear of stage changes; do not contact flag and filter (migration `023_lead_observers_exclusion.sql`, test `lead-actions.spec.ts`). Clicked through in a real browser. **Configurable lead stages (CRM-24, 16 Dec 2026):** each company names its stages, marks them in work or lost, requires fields per stage and asks for a reason when a lead is lost (`/settings/lead-stages`, migration `022_lead_stages.sql`, test `lead-stages.spec.ts`). Clicked through in a real browser. **Bitrix24 lead-list pass (16 Dec 2026, from `crm-modules.md`):** the server now filters, sorts and pages the list (no more 1,000-lead cap) and returns the tab and chip counts; click-to-sort headings, sort saved in views; "select all N matching" bulk actions; a timeline on every lead (stage, owner, edits, notes, merges, conversion) whose history is copied to the deal on convert; to-do chips (overdue, today, planned, no to-do) from lead-linked tasks; a clickable stage bar on each row; merge duplicates; a "N new leads" banner (polls every 30 s) and cross-tab refresh (migration `021_lead_timeline.sql`, test `lead-list.spec.ts`). Not clicked through in a browser yet; the board shows the first 200 leads. Earlier work: duplicate checks (phone, email, GSTIN), CSV import (Excel saved as CSV), export, web forms, bulk assign/status/delete, assignment rules, WhatsApp/call/email links. Leads carry company, designation, city, website and expected value. Convert (CRM-05) prefills from the lead, shows matching contacts and companies to reuse, copies GSTIN/state/PAN, notes, source, value and owner, moves tasks, logs the deal's first timeline entry and links the lead to its contact, company and deal (migration `019_crm_records.sql`, test `crm-convert.spec.ts`). "Converted" is only set by converting. Saved views per person (filters, columns, list or board; one opens by default), a board by status with drag and drop, chosen columns. Convert asks for the first stage's required fields (migration `020_saved_views.sql`, test `crm-views-bulk.spec.ts`) |
| Deals (board) and deal page | `/deals`, `/deals/[id]` | CRM-03, CRM-06, CRM-07 | Built on real data: several pipelines, editable stages with win probability and required fields, drag and drop, won/lost with reason, every change logged, deal timeline with notes, calls, tasks and quotes. Deals have their own company, a source and a link to the lead they came from. List view with chosen columns, stage and close-date filters, CSV export, saved views, and bulk assign, move stage, won, lost, reopen and delete; a bulk stage move skips and names deals missing that stage's required fields. 500 deals or leads update in well under 10 seconds (tested) |
| Contacts | `/contacts` | CRM-08 | Built on real data: people and companies, GSTIN check filling state and PAN, addresses, import/export CSV, create deal or invoice from a contact. Warns about an existing person (phone, email) or company (GSTIN, name) before adding one; the side panel lists the person's or company's deals, quotes, invoices and tasks and the lead it came from |
| Quotes & invoices | `/invoices`, `/print/invoice/[id]` | CRM-09, CRM-11 | Built on real data: products fill price, GST and HSN; CGST+SGST or IGST by place of supply; consecutive numbers; quote to invoice; payments; print/PDF; WhatsApp, email and UPI link. Gateway payment links need Razorpay |
| Catalog | `/catalog` | CRM-09 | Built on real data: products with HSN/SAC, unit, price and GST rate; CSV import/export |
| Company profile | `/settings/company` | SET-01 | Built: GSTIN, state, address, bank and UPI details printed on invoices |
| Analytics | `/analytics` | CRM-17 | Built on real data: invoiced, collected, outstanding, open pipeline, win rate; revenue by month and by rep; pipeline by stage; leads by source; funnel; period/pipeline/owner filters; table view and CSV export |
| My tasks | `/tasks` | TSK-01, TSK-02, TSK-16, TSK-17 | Built on real data (29 Dec 2026): list, board, deadlines and calendar; filters, saved views, group actions, quick add, favourites, mute, focus mode, custom fields, import and export; counts come from the same query as the list. **1 Jan 2027:** roles with "All roles", newest activity first, deadline board and personal planner, public saved views, short form with deadline presets, several assignees (migrations 231 to 234) |
| Projects | `/projects`, `/projects/[id]` | TSK-03, TSK-18 | Built on real data: goal, dates, tags, owner, moderators and members, private projects, who may do what, archive, join and leave, project chat, task list and files. **1 Jan 2027:** the project opens in its main chat; group, meeting and task chats, feed, calendar with meetings, files, picture, default tool, departments as members, and guests invited by link, email or phone number who see only that project and take no seat (COL-10, ADM-02; migrations 236, 237 and 239; join page `/join/guest`) |
| Kanban board (projects) | `/board` | TSK-03, TSK-04, TSK-21 | Built on real data: custom columns, drag into order, stage automation (assign, observe, notify, subtask, deadline), rights per project. **1 Jan 2027:** 13 kinds of rule with delay, condition and order, and triggers |
| Gantt | `/gantt` | TSK-09 | Built on real data: drag and resize, keyboard, four kinds of dependency that move what follows, critical path, milestones, team workload. A parent's own dates and links are changed on its task page |
| Scrum | `/scrum` | TSK-10 | Built on real data: backlog, sprints, story points, sprint board, burndown, velocity. No stand-up or planning poker |
| Templates and recurring tasks | `/tasks/templates` | TSK-07 | Built on real data: templates, schedules with pause, history of what was made. **1 Jan 2027:** access per template, subtask templates, templates for new employees, files and reminders, recurrence changed from the task (migration 235) |
| Flows | `/tasks/flows` | TSK-20 | Built on real data: queue, by the manager, or taken by members; efficiency with a limit |
| Task reports | `/tasks/reports` | TSK-11, TSK-12, TSK-19 | Built on real data: time, on time, efficiency with the tasks behind it |
| Task chats | `/tasks/chats` | TSK-05 | Built on real data (1 Jan 2027): the chats of the person's tasks, with chat and details side by side; also in Messenger |
| Task automation | `/tasks/automation` | TSK-21 | Built on real data (1 Jan 2027): rules and triggers for a project, for task statuses and for the person's own planner, with a log (migration 238) |
| Task access permissions | `/tasks/access` | TSK-14 | Built on real data (1 Jan 2027): three standard roles and own ones, given to people, departments, projects or groups |
| Departments, task settings | `/settings/departments`, `/settings/tasks` | ADM-07, TSK-08, TSK-13 | Built on real data: departments with a parent, a head and people, import from Excel and CSV, drag and drop of the tree; owners, admins and roles with “Change departments” may edit it (migration 144) |
| Team | `/settings/team`, `/join` | ADM-01, ADM-03, ADM-04 | Built on real data: invite links, roles, deactivate with hand-over, seats |
| Dropdown lists | `/settings/lists` | CRM-27 | Built on real data: eight lists, default sources cannot be removed, a rename rewrites every record that holds the value, values records hold that are not in the list can be added in one click. Owner and admins edit. A renamed default value or stage can get its original name back (migration 201, 26 Dec 2026) |
| Custom fields | `/settings/custom-fields` | ADM-13 | Built on real data: add, edit, reorder and delete fields per kind of record; required on every save or at chosen stages; limited to chosen people (hidden from every reply, not only the form); up to 50 per kind of record |
| Form layouts | `/settings/form-layouts` | ADM-13 | Built on real data: sections, hide and move fields, the company layout (per pipeline for deals) and each person's own when allowed; the name and any field required on every save cannot be hidden. The boxes and tabs of each record page can be hidden and reordered in the same way. Named layouts for chosen people or everyone, per deal pipeline, with a switch on the form (migration 203, 26 Dec 2026); layouts for departments wait on ADM-07 |
| Recycle bin | `/recycle-bin` | CRM-29 | Built on real data: deleted leads, deals, contacts, companies and quotes stay 30 days with their history and links; restore one or many; admins see everything and can destroy early |
| Change history | `/settings/history` | ADM-05, ADM-10 | Built on real data: who changed what and when over every record the person may see, by person, kind and dates. Needs the "See the full change history" right |
| CRM settings | `/settings/crm` | CRM-30 | Built on real data: repeat sales choice (repeat lead, or add the enquiry to the open deal or lead). Everyone reads it; people whose role has the CRM settings right change it; the others see it read-only. Two more ways to treat a known client while repeat leads are off (migration 202, 26 Dec 2026) **Twelve help articles checked (1 Jan 2027, see the top of `crm-modules.md`):** a usual deal length and a close date set on winning or losing (migration `217_deal_close_dates.sql`, test `deal-close-dates.spec.ts`); switching to work without leads can convert the leads in progress (test `crm-mode-convert.spec.ts`). Also from that check: web form 14-day statistics, counter reset and group actions (migration `215_web_form_stats.sql`); document templates can be switched off, ordered and kept to some pipelines (migration `216_document_template_controls.sql`); a website on the company profile (migration `218_company_website.sql`, test `company-website.spec.ts`). |
| Roles and permissions | `/settings/roles` | ADM-05 | Built on real data: starting roles, new roles copied from any role, a table of levels per kind of record, settings rights, who holds each role. Owner and admins only; everyone else sees the no-access state. Also move to stage, edit as observer, own form layout, automation per kind of record, and levels per pipeline and per stage. Select all, clone, compare roles, search, check one person, separate view rights for exceptions and the sales plan (migration 200, 26 Dec 2026) |
| Task page | `/tasks/[id]` | TSK-05, TSK-08, TSK-11, TSK-13 to TSK-15 | Built on real data: approval, status summaries, several checklists, subtasks, files, timer and time by hand, dependencies, reminders (in the app only), deadline rules, @mentions, full history. **1 Jan 2027:** a chat beside the task with files, replies, pins and the changes in it; checklists with files, people and levels; reminders by email |
| Messenger | `/messenger` | COL-03, TSK-06 | Built on real data: one-to-one and group chats, threads, @mentions, read receipts, unread counts, mute, edit/delete, create a task from a message. Refreshes every few seconds (no Socket.IO yet); no files or voice notes yet. **1 Jan 2027:** tabs for chats, projects and task chats; messages that delete themselves; project chats with guests in green |
| Billing & plan | `/settings/billing` | ADM-15 | Real plan, seats, admins and pipelines against plan limits (pipeline limit enforced). Paying and changing plans wait for the payment gateway |

Note: some early commit messages cite the wrong IDs (Deals as CRM-02, Contacts as CRM-03, Invoices as CRM-04, Analytics as CRM-05). The table above is correct.

### Known gaps in the screens

Fix these before the screens are wired to real data:

- Six screen states (PRD): most screens have loading, error and no results. First use, no access and limit reached are missing everywhere.
- Filters, "New …" buttons, Import, Export and the Board, Gantt and Calendar views are placeholders.
- Accessibility (WCAG 2.1 AA) and phone layouts have not been tested.
- The 6.7 MB combined design PNG is committed in `designs/`; the split screens in `designs/screens/` are enough.

## CRM plan: full Bitrix24 CRM (approved 16 Dec 2026)

Detail, sizes and the Bitrix24 sources are in [CRM-PLAN.md](CRM-PLAN.md). Update the status column as each phase lands.

**Document check, 26 Dec 2026 (branch `feature/crm-docs-parity`):** all Bitrix24 CRM documents were compared with the CRM and the missing parts built: a form before a new quote or invoice (CRM-39), named final stages (CRM-36), deals and companies, quotes and invoices from a sheet (CRM-34), a deal from a quote (CRM-06), catalogue rights, sections, photos and own product fields (CRM-09, ADM-05, ADM-13), merging and duplicates (CRM-22), observers and record chats (CRM-25), variables, tunnels, test logs and helper rules (CRM-44), layouts for chosen people (ADM-13), sales plan periods (CRM-43) and more form options (CRM-01). See [CRM-COVERAGE.md](CRM-COVERAGE.md).

**Second check, 1 Jan 2027 (same branch):** twelve more Bitrix24 CRM articles, with the result per article in [crm-modules.md](../crm-modules.md). Added last: layouts for departments (ADM-13), relative times and overdue marks that go away (CRM-21), name format on screen (CRM-28), goods or services on products and templates that print one of them (CRM-09, CRM-40), and detail templates for each kind of client (CRM-08). Then several sets of legal details per client, in billing, imports, exports, web forms and conversion (CRM-08), and several own companies with a default seller, each with its own GSTIN, numbers, bank accounts and logo (CRM-11, SET-01). The company can be changed on a saved document, which then takes that company's next number, and imports, web forms and automation can name it.

| Phase | Requirement IDs | Weeks | Status |
|---|---|---|---|
| 0 Paperwork: PRD rows, launch scope | CRM-27 to CRM-47 | 0.5 | Done 16 Dec 2026 |
| 1 Record foundations: custom fields, layouts, dropdowns, full person fields and client picker, recycle bin | ADM-13, CRM-27, CRM-28, CRM-29 | 8 | **Built and tested 16 Dec 2026.** Dropdown lists with rename-everywhere and stage colours (CRM-27); full person fields, client picker and duplicates by any phone or email (CRM-28); custom fields of 12 types on leads, deals, contacts, companies, quotes and invoices, with required-at-stage, private fields, conversion and import and export on leads (ADM-13); form layouts with sections, hiding, personal layouts and a layout per deal pipeline (ADM-13); a recycle bin with 30-day restore (CRM-29). What phase 1 leaves for later phases is listed in [CRM-PLAN.md](CRM-PLAN.md#phase-1-what-is-built-and-what-is-not) |
| 2 Roles and permissions on CRM records | ADM-05 | 4 | **Role switches, per-stage rules and a change history page added 26 Dec 2026** (move to stage, edit as observer, own form layout, automation per kind of record; migrations 137 and 138). Boxes and tabs on record pages can be hidden and reordered (ADM-13, migration 139). **Built and tested 16 Dec 2026.** Roles with none, own, own and shared, or all levels for view, edit and delete, and yes or no for add, import and export, enforced in the database so lists, counts, search, the dashboard and the API all obey them; settings rights for pipelines, stages, fields, layouts and automation; a Roles and permissions page. A department level waits for departments: see [CRM-PLAN.md](CRM-PLAN.md#phase-2-what-is-built-and-what-is-not) |
| 3 Lead and deal work: repeat leads, activities, counters, views, lists on every record, exceptions, pipelines, recurring deals, CRM mode | CRM-30 to CRM-38 | 14 | **In progress.** CRM-30 repeat leads and deals built and tested 18 Dec 2026 (web-form enquiry from a known phone or email links to the contact, repeat-lead filter and badge, a repeat lead converts only into a deal, deals labelled repeat enquiry or repeat deal, a company setting to add enquiries to the open deal or lead instead). CRM-31 activities built and tested 18 Dec 2026 (calls, meetings, to-dos and logged emails with deadlines, reminders and colours on leads, deals, contacts and companies; incoming items for enquiries and payments; reminders swept every 30 seconds; automatic completion on stage change). CRM-32 counters and focus built and tested 18 Dec 2026 (Incoming and Planned chips per person with a manager's team table, a settable window, focus ordering with a needs-attention badge, deal flags computed by the server, stored per-record summaries and JIT off for speed). CRM-33 Activities and Calendar views built and tested 18 Dec 2026 (leads and deals in columns by next to-do with drag to reschedule, a month calendar by created date, next to-do, close date or a company date field with drag, saved views for both). CRM-34 the same list on every record built and tested 21 Dec 2026 (deals, contacts, companies, quotes and invoices lists run on the server with sort, bulk actions on everything a filter matches, saved views and dependencies; timelines for contacts, companies, quotes and invoices written by triggers; the export is made by the server, refuses without the export right and caps at 20,000 rows; inline edit on all six lists, shown only where the database would allow the save; the lead list gets value, added-by and changed-by filters and UTM tags). CRM-35 exceptions list built and tested 21 Dec 2026 (add by line, search, comment, remove; a lead marked do not contact lists its numbers and emails; the blocked check waits for the email and telephony channels). CRM-37 recurring deals built and tested 21 Dec 2026 (repeat every N days, weeks or months in IST, never twice, missed runs caught up, a list of schedules). CRM-36 pipelines built and tested 21 Dec 2026 (deal permissions per pipeline on each role, copy a pipeline with its stages, permissions and layout, the default pipeline cannot be deleted). CRM-38 CRM mode built and tested 21 Dec 2026 (with or without leads; without, a web enquiry is a contact and a deal and the Leads page is hidden). Phase 3 is complete. **Lead list parity pass (CRM-03, CRM-05, CRM-21, CRM-25) built and tested 23 Dec 2026:** row menus and bulk "visible to everyone" on leads, deals, contacts and companies; click-to-filter by person; cross-tab refresh; bulk create-task; hover cards; deal list sort-by-heading and in-place stage change; convert into any existing contact or company (see CRM-PLAN) |
| 4 Quotes, invoices, products, documents | CRM-39 to CRM-42, CRM-09 | 6.5 | **Built and tested 23 Dec 2026.** CRM-09 products on leads and deals, CRM-40 documents from templates built 22 Dec 2026 (see CRM-PLAN). CRM-42 currencies and units built and tested 23 Dec 2026 (dated exchange rates, product lines price in the record's currency, quotes and invoices stay in ₹; migrations 100–101). CRM-41 email templates built and tested 21 Dec 2026 (merge fields, personal and shared templates, a picker when logging an email; nothing is sent until a provider is chosen). CRM-39 quote and invoice stages built and tested 21 Dec 2026 (configurable stages, board, deadline view, new quote or invoice from a deal, contact, company or list row) |
| 5 CRM forms, fully | CRM-01 | 2 | **Built 22 Dec 2026** (builder, consent, duplicate modes, owner queue, hidden tags, reCAPTCHA, after-send actions; callback and Facebook ads wait on providers). **26 Dec 2026** (migration 204): client-only and record type forms, ready-made forms, active deal, personal links for 14 days, show rules with several conditions, own messages, redirect pause, autocomplete, Google Analytics ID, more looks |
| 6 Reports | CRM-43 | 2.5 | **Built and tested 21 Dec 2026** (classic and conversion funnels, reports per person, sales plan, scheduled report emails through a mailer interface that writes to an outbox until a provider is chosen). The custom report builder (CRM-18) is untouched |
| 7 Automation rules, triggers, test mode, tunnels | CRM-44, CRM-45, CRM-36 | 10 | **Built and tested 23 Dec 2026** (board per record type and stage, rule catalogue, AND/OR conditions, timing incl. working hours, test mode on deals, working hours settings, per-record automation tab; migration 090). Chat, email and call triggers run on our own channels, and rules run on custom record types; rules that need a real provider are not connected. **26 Dec 2026:** company variables and constants, "Edit variable" and "Math operations", a Pipelines and tunnels tab, saved test logs, copying rules between kinds of record, "Restart automation rules" (migrations 190, 191). Test mode on a real deal waits for the channel providers |
| 8 Workflows, custom record types | CRM-46, CRM-47 | 10 | **CRM-47 built and tested 23 Dec 2026** (company-defined record types with stages, products, links, per-type role access, list/board/item screens with no code change; migrations 110–112). Items import from a file. **CRM-46 built and tested 23 Dec 2026**: step-by-step and state-based workflows, approvals in turn, custom fields in conditions and field changes (migrations 120, 124); company variables and constants in blocks and conditions (migration 190, 26 Dec 2026) |
| 9 Channels | CRM-13 to CRM-16 | after provider choices | **CRM-13, CRM-14, CRM-15 framework built and tested 23 Dec 2026** (shared inbox, website chat widget, telephony call log, all behind provider interfaces with channel events for automation; migrations 102–103). Real providers and CRM-16 marketing not started |

## Phases

Each phase ends with a "done when" check. Do not start the next phase until the tenant isolation tests pass.

### Phase 1 — Backend base

Build the NestJS app and the rules every later module depends on.

**Done:**
- ✓ Monorepo: apps/web, apps/api, packages/shared (npm workspaces)
- ✓ PostgreSQL 18 (Docker Compose, local dev on port 5433)
- ✓ Tables: `tenants`, `users`, `memberships`, `sessions`, `leads`
- ✓ Row-level security: app role (crm_app) cannot BYPASSRLS, tenant context via app.tenant_id
- ✓ Sign-up: creates tenant + user + membership
- ✓ Sign-in: returns session token
- ✓ Leads CRUD: auto-scoped to tenant_id by RLS policies
- ✓ Database service: connection pooling, transaction handling with tenant context

**Remaining:**
- Two-step sign-in (for now single-step only)
- Password rules, idle sign-out, login history (ADM-08)
- ✓ Invites by copyable link (shared by WhatsApp or email), names at sign-up and join, deactivate with hand-over of open tasks, leads and deals, owner and admins up to the plan limit, seats shown and invites blocked when full, sign-out, company switcher (ADM-01, ADM-03, ADM-04). Migration `012_team.sql`, page `/settings/team`, join page `/join`.
- Still to do for ADM-01 to ADM-04: invite by phone or CSV, the partner kind of user (ADM-02; guests are built for projects), buying seats in-app (needs the payment gateway), transferring ownership, sending invite emails (needs an email provider)
- Roles and permissions framework (ADM-05)
- ✓ Departments with a parent, a head and people, import from Excel and drag and drop (ADM-07), and a role switch for who may edit them
- Company profile settings: timezone, currency, date format (SET-01)
- ✓ Activity log (ADM-10): sign-ins, settings and user changes, exports, deletions and (switched on by the company) record views, at `/settings/activity-log`; nobody can edit or delete an entry (migration `219_activity_log.sql`, test `activity-log.spec.ts`). Support access is logged once that feature exists
- Shared types client for web (packages/shared)
- Tenant isolation test suite: two companies, every endpoint checked
- CI workflow (needs GitHub remote)

**Done when:** sign-up/sign-in pages wired on web, two test companies confirm isolation, isolation test suite passes.

✓ **Phase 1 complete** (3 Dec 2026): Auth guard validates tenant against user memberships (CRM-01 security fix); isolation test suite passes with 7/7 tests passing; RLS policies confirmed working at database level.

### Phase 2 — CRM on real data

Replace the sample data in each CRM screen with API calls, one screen at a time.

- Leads: create, import from Excel (5,000 rows under 1 minute), duplicate checks on +91 phone, email and GSTIN (CRM-01); lists with filters, saved views and bulk actions (CRM-03); assignment rules (CRM-04); convert lead to contact, company and deal (CRM-05).
- Deals: several pipelines, required fields per stage, every move logged (CRM-06); deal page with one timeline (CRM-07).
- Contacts and companies with GSTIN check and state from its first two digits (CRM-08).
- Products and services with HSN/SAC and GST rate (CRM-09).
- GST quotes and invoices: CGST+SGST or IGST by place of supply, consecutive numbers per financial year (max 16 characters), PDF, payment link (CRM-11).
- Sales dashboard whose numbers match the list views (CRM-17).

**Phase 2 progress (session complete):**

**Leads (CRM-01, CRM-03)** — ✅ Feature-complete:
- ✅ Database: phone_normalized, email_lower, gstin, owner_id with indexes; duplicates view
- ✅ API: Full CRUD with field normalization; getDuplicates() endpoint
- ✅ UI: Tabs, filters (search/status/source/owner/dates), bulk operations (status/delete)
- ⏳ Still needed: Assignment rules (CRM-04), Lead conversion (CRM-05), Excel import (needs Redis)

**Deals (CRM-06, CRM-07)** — ✅ Wired and working:
- ✅ Database: pipelines, pipeline_stages, deals, deal_activities with RLS; default pipeline + 5 stages
- ✅ API: Full CRUD; getPipelines(), getPipelineWithStages(), getDealsByPipeline()
- ✅ UI: Kanban board connected to API; create deals, move between stages, search
- ⏳ Still needed: Drag-drop (MVP has quick buttons), deal detail page, activity timeline

**Contacts & Companies (CRM-08)** — ✅ API complete:
- ✅ Database: companies, contacts tables with phone/email normalization
- ✅ API: Full CRUD endpoints for contacts and companies
- ⏳ UI: Web components for listing and creating

**Products (CRM-09)** — ✅ API complete:
- ✅ Database: products table with SKU, HSN/SAC codes, GST rates
- ✅ API: Full CRUD endpoints, soft-delete via is_active
- ⏳ UI: Product catalog page

**Quotes & Invoices (CRM-11)** — ✅ API complete:
- ✅ Database: invoices, invoice_line_items, invoice_payments tables
- ✅ GST compliance: CGST+SGST (same state) or IGST (inter-state)
- ✅ Financial year auto-detection (Apr-Mar)
- ✅ Automatic invoice numbering (YYYY/00001 format)
- ✅ Payment tracking: partial and full payments
- ✅ API: 7 endpoints covering quote/invoice CRUD, line items, payments
- ⏳ UI: Invoice/Quote editor with line items
- ⏳ PDF generation
- ⏳ Payment link generation (Razorpay)

**Lead Conversion (CRM-05)** — ✅ API complete:
- ✅ One convert step (`POST /leads/:id/convert`) with a preview and duplicate matches (`GET /leads/:id/convert-preview`); the separate convert-to-contact/deal/quote endpoints were removed (they skipped the already-converted check)
- ✅ Conversion status tracking
- ⏳ UI: Convert buttons and status display

**Sales Dashboard (CRM-17)** — ✅ API complete:
- ✅ Leads metrics: by status/source, conversion rate
- ✅ Deals metrics: by stage/status with values
- ✅ Revenue metrics: realized/pending/invoiced
- ✅ Conversion funnel: Leads → Contacts → Deals → Invoices
- ⏳ UI: Dashboard charts and analytics page

**Assignment Rules (CRM-04)** — ✅ API complete:
- ✅ Rule types: source match, fixed user, round-robin
- ✅ Priority-based rule evaluation
- ✅ Auto-assign leads on creation
- ✅ Fair workload distribution
- ⏳ UI: Rule management page

**Phase 2 progress (session 4):**

Bugs fixed:
- ✅ Lead → deal: use correct columns from leads table
- ✅ Lead → quote: generate required invoice_number and financial_year
- ✅ GST calculation: per-line tax rates, tenant state comparison (CGST+SGST vs IGST)
- ✅ Database: BIGINT parser (numbers no longer returned as strings)
- ✅ Authentication: sign-in and sign-up pages with token/tenantId storage

Infrastructure:
- ✅ Next.js API rewrite: /api/* proxies to backend:3001
- ✅ Tenant state migration (008) for GST calculations

**Verified 5 Dec 2026 (API calls through the web proxy, not yet clicked through in a browser):**
- ✅ Migrations 001–010 applied locally
- ✅ Sign-up and sign-in work as `crm_app` via SECURITY DEFINER auth functions (009); new companies get a default pipeline (New, Qualified, Proposal sent, Negotiation, Won)
- ✅ Lead → contact → deal → quote; invoice with mixed 5% and 18% lines gives correct CGST/SGST; partial payment recorded
- ✅ Quotes (`Q/2026-27/00001`) and invoices (`2026-27/00001`) have separate series; dates in IST
- ✅ Another company gets 404 on our invoice and 401 when it sends our tenant ID
- ✅ API builds under TypeScript strict mode; web type-checks

**Still TODO for Phase 2:**
- Click through every screen in the browser (states, buttons, convert actions in the Leads UI)
- Add Vitest unit tests for GST, invoice numbers, and lead conversions
- Extend isolation test suite (new modules: products, invoices, dashboard, assignment-rules)
- Replace MAX+1 invoice numbering with a counter row (unique index now rejects races instead of duplicating)
- Tenant state is never set yet, so every invoice is treated as same-state (CGST+SGST); needs company settings (SET-01)
- ✅ `migrate` script added (`apps/api/scripts/migrate.mjs`, tracked in `schema_migrations`). An existing local database needs `npm run migrate -w apps/api -- --baseline` once (with `MIGRATION_DATABASE_URL` set to the postgres superuser)
- Fix analytics COLORS array (use design tokens instead of hardcoded hex)
- ✓ UI: Convert from the lead panel
- UI: Product catalog page

**Done when:** All migrations applied. Lead → Contact → Deal → Invoice workflow tested end-to-end. Browser test shows pipeline and payment recording.
**Phase 3:** Tasks, Notifications, Real-time, Search, Messenger.

### Phase 3 — Tasks

**Done (11 Dec 2026):**
- ✓ Create tasks with owner, helpers, watchers, deadline, priority, checklist, tags and links to CRM records (TSK-01). Overdue is computed at read time, so a task turns overdue the minute its deadline passes.
- ✓ My tasks list, board and calendar with filter counts that match (TSK-02).
- ✓ Projects with members; private projects hidden from non-members by RLS (TSK-03). Board with custom columns and drag and drop; moves logged (TSK-04).
- ✓ Task page with comments, @mentions, subtasks and full history (TSK-05).
- ✓ Migration `011_tasks.sql`; isolation tests in `apps/api/test/tasks-isolation.spec.ts`.

**Remaining:**
- Reminders and overdue notices by email need an email provider; they come in the app now.
- People who joined before names were added are named from their email until they set a name.

**Done (29 Dec 2026):** files, notifications, project rights, paging, and the rest of the tasks and projects module (TSK-07 to TSK-21). Plan, what is built and what is left out: [TASKS-PLAN.md](TASKS-PLAN.md). Migrations 140 to 143, and 231 to 239 for the second comparison with Bitrix24 (1 Jan 2027, [TASKS-GAPS.md](TASKS-GAPS.md)).

**Done when:** the My tasks counts match the lists, and a private project's tasks never show in search for outsiders.

### Phase 4 — Real time, chat, notifications, search

- Socket.IO gateway authenticated by the session; every room and event scoped by `tenant_id`.
- Messenger: one-to-one and group chats, threads, files, voice notes, read receipts, offline delivery (COL-03). Target: 95% of messages reach an online person within 1 second.
- Live updates on Deals and Tasks boards when someone else moves a card.
- Notifications in app, push and email digest, with mute settings (COL-12).
- Ctrl K search across people, deals, tasks, files and messages with PostgreSQL full-text search, respecting permissions, first results within 300 ms (COL-13).
- File storage in S3 Mumbai, paths prefixed with `tenant_id`; backups copied to Hyderabad.

**Done (14 Dec 2026):**
- ✓ Messenger with direct and group chats, threads, @mentions, read receipts, unread counts, mute, edit and delete (COL-03). Chats are private to their members in RLS, so admins cannot read them (ADM-04).
- ✓ Task from a chat message, linking back to it (TSK-06). From a feed post or an email is still to do: neither exists in the app yet.
- ✓ In-app notifications: task given to you, added to a task, mentions in tasks and chats, leads and deals given to you, added to a group (COL-12).
- ✓ Ctrl K search across people, leads, contacts, companies, deals, tasks, invoices and messages, filtered by RLS (COL-13).
- ✓ Migration `018_chat_notifications.sql`; isolation tests in `apps/api/test/collab-isolation.spec.ts`.

**Remaining:**
- Socket.IO push: the screens poll every 4 to 20 seconds today, so delivery is not yet within 1 second.
- Live board updates when someone else moves a card.
- Files and voice notes (need S3), phone push and email digest (need providers), per-type mute settings.
- Full-text search index if search slows down past 300 ms on large companies.

**Done when:** two people in one company chat and see each other's board changes live, and a person in another company sees none of it.

### Phase 5 — Selling the product

- Subscription page on real data: plan, usage meters, add-ons, payment method, GST billing details, invoice PDFs; warning at 80% of a limit (ADM-15).
- Payment gateway: UPI autopay, cards, NACH, net banking; GST invoices for our own subscriptions (SA-08).
- Failed payment steps: retry, reminders, read-only, suspension (SA-09).
- Super-admin panel: staff accounts (SA-01), overview (SA-02), tenants list and page (SA-03, SA-04), log in as admin for support (SA-05), second-admin approval (SA-06), plans and licences (SA-07), servers and jobs (SA-12), staff audit log (SA-16).
- Backups every night at 03:00 IST and before upgrades, with weekly restore tests (SA-13); customer data download and export (ADM-11).

**Done when:** a new company can start a trial, pay, get a GST invoice, and staff can manage it from the super-admin panel with every action audited.

### Phase 6 — Launch readiness

- Fill in the six screen states on every screen.
- WCAG 2.1 AA check (keyboard, screen reader, contrast) and phone layouts.
- Email and SMS providers connected.
- Load test at 250 users in one company; check the 300 ms search and 1 second chat targets.
- Security review of the API and the isolation tests.
- Production on managed AWS (Mumbai), monitoring and alerts (disk over 80%, failed jobs).
- Test server: one Lightsail instance in us-east-1 running `deploy/docker-compose.yml`, dummy data only. Mumbai Lightsail and RDS are blocked by the AWS organization (SCP `p-10dt3ski`)

**Done when:** every launch-scope requirement in ARCHITECTURE.md meets its acceptance criterion in the PRD.

## Business suite: Bitrix24 feature parity

Added 14 Dec 2026 at the owner's request. Each row is a Bitrix24 area and an open-source product we study for how it does the job. Work goes one row at a time, top to bottom; a row is done only when it has a migration with `tenant_id` and RLS, an isolation test, all six screen states, design tokens only, PRD IDs cited, and this table updated.

**How we use each repo.** ARCHITECTURE.md decision 1 rules out GPL and AGPL duties, so we never copy code from those repos. We read them for data models and workflows and write our own code ("pattern only"). Where the product is a separate program we can run beside ours without linking it into our code (Jitsi, FreeSWITCH), "run beside" means we deploy it as its own container and talk to it over its API. Licences were checked against each repo's LICENSE file on 14 Dec 2026.

| # | Area | Reference repo | Licence | How we use it | PRD IDs | Status |
|---|---|---|---|---|---|---|
| 1 | CRM: leads, deals, contacts | [espocrm/espocrm](https://github.com/espocrm/espocrm) | AGPL-3.0 | Pattern only | CRM-01, 03 to 09, 11, 17 | Done 15 Dec 2026: convert with reuse of existing records, record links, duplicate warnings, related records, saved views, lead board, deal list and bulk actions, stage rules on convert. Clicked through in a real browser (saved views, columns, board drag and keyboard move, bulk stage skip, required close date on convert). Missing: the no-access and limit-reached states, which wait on ADM-05. CRM-13 inbox waits for the WhatsApp and email providers |
| 2 | Projects: tasks, Gantt, Kanban | [opf/openproject](https://github.com/opf/openproject) | GPL-3.0 | Pattern only | TSK-01 to TSK-12 (done, except TSK-06 from a feed post or an email) | Tasks, Kanban, Gantt, Scrum, recurring tasks and time are built in our own code |
| 3 | HR and time tracking | [ever-co/gauzy](https://github.com/ever-co/gauzy) | AGPL-3.0 | Pattern only | HR-01 to 07, ADM-07 | Not started |
| 4 | Team chat | [RocketChat/Rocket.Chat](https://github.com/RocketChat/Rocket.Chat) | MIT (except `ee/` folders) | Pattern only | COL-01 to 04, 10, 12 | Messenger built; Socket.IO, files, voice notes, feed next. Files wait for storage (row 11) |
| 5 | Video meetings | [jitsi/jitsi-meet](https://github.com/jitsi/jitsi-meet) | Apache-2.0 | Run beside: our own Jitsi container, rooms opened from calendar, chat and deals | COL-05 | Not started |
| 6 | Knowledge base | [BookStackApp/BookStack](https://github.com/BookStackApp/BookStack) | MIT | Pattern only | COL-11 | Not started |
| 7 | Online store | [odoo/odoo](https://github.com/odoo/odoo) (website_sale) | LGPL-3.0 | Pattern only | SITE-03 (P2) | Not started. Paid orders need the payment gateway decision |
| 8 | Marketing automation | odoo/odoo (marketing_automation is Odoo Enterprise, not in this repo) | LGPL-3.0 for the open modules | Pattern only, from the open mass_mailing module | CRM-16 | Not started. Sending needs the email, SMS and WhatsApp provider decisions |
| 9 | Accounting and invoicing | [frappe/erpnext](https://github.com/frappe/erpnext) | GPL-3.0 | Pattern only | CRM-11 (done), CRM-12, Tally sync | GST invoices done. PRD rules out full accounting in year one ("we sync with Tally"); see Open decisions |
| 10 | Inventory and warehouse | frappe/erpnext (Stock) | GPL-3.0 | Pattern only | CRM-10; inventory add-on in pricing | Not started. PRD rules out full warehouse management in year one; simple stock (CRM-10) first |
| 11 | Files and sharing | [nextcloud/server](https://github.com/nextcloud/server) | AGPL-3.0 | Pattern only | COL-08, COL-09 (P2) | Not started. Needs file storage: S3 on cloud, or a local disk or MinIO volume onsite |
| 12 | Workflow automation | [n8n-io/n8n](https://github.com/n8n-io/n8n) | Sustainable Use License (not open source; no reselling it as a service) | Pattern only. Never bundle or host n8n for customers | HR-08, HR-09, HR-10, ADM-14 | Not started |
| 13 | Helpdesk | [zammad/zammad](https://github.com/zammad/zammad) | AGPL-3.0 | Pattern only | CRM-13 (inbox); tickets not in PRD | Not started. Email and WhatsApp channels need provider decisions |
| 14 | Telephony and call center | [signalwire/freeswitch](https://github.com/signalwire/freeswitch) | MPL-1.1 | Run beside, or a cloud provider (Exotel, Knowlarity, MyOperator) as the PRD names | CRM-15 | Not started. Needs a decision between our own FreeSWITCH and a cloud provider |
| 15 | Website builder | odoo/odoo (website) | LGPL-3.0 | Pattern only | SITE-01 (landing pages), SITE-02 (P2) | Not started |

The OpenProject link in the request (`opnproject/opnproject`) does not exist; the real repository is `opf/openproject`, and Ever Gauzy now lives at `ever-co/gauzy`.

Anything a row needs from an outside provider (email, SMS, WhatsApp, payment gateway, phone provider) is built up to the provider boundary and marked "blocked on provider" here. We do not ship screens that pretend to send or charge.

## After launch

Kept in the PRD with their IDs, built after the first paying customers: WhatsApp and email inbox (CRM-13), feed (COL-01), calendar (COL-06), drive (COL-08), people directory (HR-01), clock-in and top-bar timer (HR-03), native mobile apps (MOB-01 to MOB-05), WhatsApp Business Platform, and the P1 items in each area.

The sidebar already shows some of these (Feed, Calendar, Drive, the "Working · 3h 12m" timer). Hide them or mark them "coming soon" before launch.

## Open decisions

- ✓ ~~Where the backend lives~~ → apps/api in a monorepo (decided 3 Dec 2026)
- Business suite rows (14 Dec 2026): the owner asked for all 15 areas "ready to deploy onsite". Three PRD lines conflict and need the owner's call: the PRD rules out on-premise or self-hosted editions, full accounting (Tally sync instead) and full warehouse management in year one, and ARCHITECTURE.md's launch scope does not include most of these rows. Until decided, the rows are built after the launch-scope items, in table order, and onsite deployment uses `deploy/docker-compose.yml`.
- Payment gateway provider (Razorpay, Cashfree or another) and GST service provider.
- Email, SMS and push providers.
- PostgreSQL vs. TypeORM vs. Drizzle vs. plain SQL (currently using plain `pg` + SQL migrations; decided vs. ORM for maximum control over RLS policies).
