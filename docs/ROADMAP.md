# Roadmap to launch

Written 3 Dec 2026. Scope and stack come from [ARCHITECTURE.md](ARCHITECTURE.md); requirement IDs come from [PRD.md](PRD.md). Update the status column as work lands.

## Where we are

The web app has screens built from the designs, filled with **sample data**. Nothing is saved, nobody can sign in, and there is no backend yet.

| Screen | Route | Requirement IDs | State |
|---|---|---|---|
| Workspace layout (sidebar, top bar) | all | — | Built |
| Leads | `/leads` | CRM-01, CRM-03 | UI only |
| Deals (board) | `/deals` | CRM-03, CRM-06 | UI only. Drag and drop works in the browser but is not saved |
| Contacts | `/contacts` | CRM-08 | UI only. Detail panel has sample data for Jaipur Handlooms only |
| Quotes & invoices | `/invoices` | CRM-11 | UI only. Tax shown is sample text, not calculated |
| Analytics | `/analytics` | CRM-17 | UI only |
| My tasks | `/tasks` | TSK-02 | UI only. List view only |
| Messenger | `/messenger` | COL-03, TSK-06 | UI only. Messages are not sent |
| Billing & subscription | `/settings/billing` | ADM-15 | UI only. Sidebar "Settings" opens it until other settings pages exist |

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

- New NestJS project (separate `api/` folder or a monorepo, decide first), PostgreSQL, Redis, BullMQ, Docker for local development.
- Tables `tenants`, `users`, `memberships`, `roles`; every company table has a non-null `tenant_id`.
- Row-level security on, app connects as a role that cannot bypass it, tenant set per request from the session (ARCHITECTURE.md, Tenant isolation rules 1–4).
- Sign-in, sessions, two-step sign-in, password rules, idle sign-out, login history (ADM-08).
- Users and invites, kinds of users, seats, owner and admins (ADM-01 to ADM-04).
- Roles and permissions for CRM and tasks (ADM-05); departments (ADM-07).
- Company profile: IST, INR, DD MMM YYYY, April–March financial year (SET-01).
- Activity log nobody can edit (ADM-10).
- Shared API client and types used by the Next.js app.
- **Tenant isolation test suite** (rule 5): two companies, every endpoint, search, export and report checked. Runs in CI and blocks a release when it fails.

**Done when:** a person can sign up a company, invite a colleague, sign in with two-step sign-in, and the isolation tests pass in CI.

### Phase 2 — CRM on real data

Replace the sample data in each CRM screen with API calls, one screen at a time.

- Leads: create, import from Excel (5,000 rows under 1 minute), duplicate checks on +91 phone, email and GSTIN (CRM-01); lists with filters, saved views and bulk actions (CRM-03); assignment rules (CRM-04); convert lead to contact, company and deal (CRM-05).
- Deals: several pipelines, required fields per stage, every move logged (CRM-06); deal page with one timeline (CRM-07).
- Contacts and companies with GSTIN check and state from its first two digits (CRM-08).
- Products and services with HSN/SAC and GST rate (CRM-09).
- GST quotes and invoices: CGST+SGST or IGST by place of supply, consecutive numbers per financial year (max 16 characters), PDF, payment link (CRM-11).
- Sales dashboard whose numbers match the list views (CRM-17).

**Done when:** a lead can go from creation to a paid GST invoice, every step is saved and logged, and the dashboard matches the lists.

### Phase 3 — Tasks

- Create tasks with owner, helpers, watchers, checklist, files, links to records (TSK-01).
- My tasks list, board and calendar with filter counts that match (TSK-02).
- Projects with their own permissions (TSK-03); board view with drag and drop, moves logged (TSK-04).
- Task page with comments, @mentions, subtasks and history (TSK-05).
- Create a task from a chat message (TSK-06).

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

**Done when:** every launch-scope requirement in ARCHITECTURE.md meets its acceptance criterion in the PRD.

## After launch

Kept in the PRD with their IDs, built after the first paying customers: WhatsApp and email inbox (CRM-13), feed (COL-01), calendar (COL-06), drive (COL-08), people directory (HR-01), clock-in and top-bar timer (HR-03), native mobile apps (MOB-01 to MOB-05), WhatsApp Business Platform, and the P1 items in each area.

The sidebar already shows some of these (Feed, Calendar, Drive, the "Working · 3h 12m" timer). Hide them or mark them "coming soon" before launch.

## Open decisions

- Where the backend lives: an `api/` folder in this repo (monorepo) or a separate repository.
- Payment gateway provider (Razorpay, Cashfree or another) and GST service provider.
- Email, SMS and push providers.
