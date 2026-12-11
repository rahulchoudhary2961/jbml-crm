# Roadmap to launch

Written 3 Dec 2026. Scope and stack come from [ARCHITECTURE.md](ARCHITECTURE.md); requirement IDs come from [PRD.md](PRD.md). Update the status column as work lands.

## Where we are

**Monorepo structure:** apps/web (Next.js), apps/api (NestJS), packages/shared. 
**Database:** Postgres 18 with tenant isolation via row-level security (RLS). Docker Compose runs locally on port 5433.
**API skeleton:** Auth (sign-up, sign-in), Leads (CRUD), database connection pooling with tenant context.
**Web app:** Screens built from designs on sample data. Ready to wire to API once sign-up/sign-in pages exist.

| Screen | Route | Requirement IDs | State |
|---|---|---|---|
| Workspace layout (sidebar, top bar) | all | — | Built |
| Leads | `/leads`, `/f/[key]`, `/settings/assignment` | CRM-01, CRM-03, CRM-04, CRM-05 | Built on real data: duplicate checks (phone, email, GSTIN), CSV import (Excel saved as CSV), export, web forms, bulk assign/status/delete, assignment rules, one-step convert, WhatsApp/call/email links. Saved views not built yet |
| Deals (board) and deal page | `/deals`, `/deals/[id]` | CRM-03, CRM-06, CRM-07 | Built on real data: several pipelines, editable stages with win probability and required fields, drag and drop, won/lost with reason, every change logged, deal timeline with notes, calls, tasks and quotes |
| Contacts | `/contacts` | CRM-08 | Built on real data: people and companies, GSTIN check filling state and PAN, addresses, import/export CSV, create deal or invoice from a contact |
| Quotes & invoices | `/invoices`, `/print/invoice/[id]` | CRM-09, CRM-11 | Built on real data: products fill price, GST and HSN; CGST+SGST or IGST by place of supply; consecutive numbers; quote to invoice; payments; print/PDF; WhatsApp, email and UPI link. Gateway payment links need Razorpay |
| Catalog | `/catalog` | CRM-09 | Built on real data: products with HSN/SAC, unit, price and GST rate; CSV import/export |
| Company profile | `/settings/company` | SET-01 | Built: GSTIN, state, address, bank and UPI details printed on invoices |
| Analytics | `/analytics` | CRM-17 | Built on real data: invoiced, collected, outstanding, open pipeline, win rate; revenue by month and by rep; pipeline by stage; leads by source; funnel; period/pipeline/owner filters; table view and CSV export |
| My tasks | `/tasks` | TSK-01, TSK-02 | Built on real data: list, board and calendar; tab and filter counts come from the same query as the list |
| Kanban board (projects) | `/board` | TSK-03, TSK-04 | Built on real data: projects (private ones members-only via RLS), custom columns, drag and drop logged in task history |
| Team | `/settings/team`, `/join` | ADM-01, ADM-03, ADM-04 | Built on real data: invite links, roles, deactivate with hand-over, seats |
| Task page | `/tasks/[id]` | TSK-05 | Built on real data: checklist, subtasks, comments with @mentions, full change history. No files, timer or dependencies yet |
| Messenger | `/messenger` | COL-03, TSK-06 | UI only. Messages are not sent |
| Billing & plan | `/settings/billing` | ADM-15 | Real plan, seats, admins and pipelines against plan limits (pipeline limit enforced). Paying and changing plans wait for the payment gateway |

Note: some early commit messages cite the wrong IDs (Deals as CRM-02, Contacts as CRM-03, Invoices as CRM-04, Analytics as CRM-05). The table above is correct.

### Known gaps in the screens

Fix these before the screens are wired to real data:

- Six screen states (PRD): most screens have loading, error and no results. First use, no access and limit reached are missing everywhere.
- Filters, "New …" buttons, Import, Export and the Board, Gantt and Calendar views are placeholders.
- Accessibility (WCAG 2.1 AA) and phone layouts have not been tested.
- The 6.7 MB combined design PNG is committed in `designs/`; the split screens in `designs/screens/` are enough.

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
- Still to do for ADM-01 to ADM-04: invite by phone or CSV, guest and partner kinds of user (ADM-02), buying seats in-app (needs the payment gateway), transferring ownership, sending invite emails (needs an email provider)
- Roles and permissions framework (ADM-05); departments (ADM-07)
- Company profile settings: timezone, currency, date format (SET-01)
- Activity log (ADM-10)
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
- ✅ convertLeadToContact() with auto-company creation
- ✅ convertLeadToDeal() with auto-pipeline assignment
- ✅ convertLeadToQuote() for quote creation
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
- UI: Add convert buttons in leads list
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
- File attachments on tasks (TSK-01) need S3 file storage.
- "The owner is notified at once" (TSK-01) and @mention alerts need notifications (COL-12, Phase 4). Mentions are already stored.
- Create a task from a chat message (TSK-06) needs the real messenger (Phase 4).
- People who joined before names were added are named from their email until they set a name.
- Project permissions (TSK-03, ADM-05): any member of the company can rename or delete a public project through the API. Limit this to the project owner and admins once roles exist.
- Lists show the first 100 tasks; add paging before large teams use it.

**Done when:** the My tasks counts match the lists, and a private project's tasks never show in search for outsiders.

### Phase 4 — Real time, chat, notifications, search

- Socket.IO gateway authenticated by the session; every room and event scoped by `tenant_id`.
- Messenger: one-to-one and group chats, threads, files, voice notes, read receipts, offline delivery (COL-03). Target: 95% of messages reach an online person within 1 second.
- Live updates on Deals and Tasks boards when someone else moves a card.
- Notifications in app, push and email digest, with mute settings (COL-12).
- Ctrl K search across people, deals, tasks, files and messages with PostgreSQL full-text search, respecting permissions, first results within 300 ms (COL-13).
- File storage in S3 Mumbai, paths prefixed with `tenant_id`; backups copied to Hyderabad.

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

## After launch

Kept in the PRD with their IDs, built after the first paying customers: WhatsApp and email inbox (CRM-13), feed (COL-01), calendar (COL-06), drive (COL-08), people directory (HR-01), clock-in and top-bar timer (HR-03), native mobile apps (MOB-01 to MOB-05), WhatsApp Business Platform, and the P1 items in each area.

The sidebar already shows some of these (Feed, Calendar, Drive, the "Working · 3h 12m" timer). Hide them or mark them "coming soon" before launch.

## Open decisions

- ✓ ~~Where the backend lives~~ → apps/api in a monorepo (decided 3 Dec 2026)
- Payment gateway provider (Razorpay, Cashfree or another) and GST service provider.
- Email, SMS and push providers.
- PostgreSQL vs. TypeORM vs. Drizzle vs. plain SQL (currently using plain `pg` + SQL migrations; decided vs. ORM for maximum control over RLS policies).
