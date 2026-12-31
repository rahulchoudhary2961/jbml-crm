# Architecture and launch scope

Decided 3 Dec 2026. This replaces the "Technical architecture (proposed)" section of [PRD.md](PRD.md), which suggested Frappe Framework. Everything else in the PRD still applies.

## Decisions

| # | Decision | Why |
|---|---|---|
| 1 | Build our own stack in TypeScript, not on Frappe | One language for web, server and mobile; the existing Next.js app and design system carry over; no GPL/AGPL licence duties |
| 2 | All companies share one PostgreSQL database; every company-owned row has a `tenant_id`, enforced by Postgres row-level security | Simple and cheap to run at 5,000 companies. Replaces the PRD rule "one database per company" |
| 3 | Launch with fewer features (see Launch scope) | The full P0 list is too large for a 5-month build by a small team |
| 4 | Modular monolith: one codebase, one module per domain | Split a module into its own service only when it needs to scale on its own |

## Stack

| Layer | Choice | Notes |
|---|---|---|
| Web app | Next.js (React), this repo | Design tokens in `tailwind.config.js`, components in `components/ui/` |
| Backend | NestJS (Node.js, TypeScript) | One module per domain: `platform`, `access`, `crm`, `tasks`, `chat`, `billing`; each owns its routes, data and permission checks |
| Database | PostgreSQL with row-level security | See Tenant isolation rules |
| Cache, sessions, jobs | Redis, with BullMQ for background jobs | Notifications, email, imports. Add Kafka or Temporal only when automation (HR-08, HR-10) needs it |
| Real-time | WebSocket (Socket.IO) | Chat, live updates, presence |
| Files | Amazon S3, Mumbai region; backups copied to Hyderabad | Meets the PRD rule: data in India, backups in a second Indian region |
| Search | PostgreSQL full-text search at launch | Move to Meilisearch or OpenSearch if Ctrl K misses the 300 ms target |
| Video (after launch) | LiveKit or Jitsi | COL-05 is P1. Do not build video ourselves |
| Mobile (after launch) | React Native with Expo | Reuses TypeScript types and API client. At launch the web app must work on phones |
| Hosting | Docker containers on a managed AWS service | Kubernetes only when the team and load need it |

## Tenant isolation rules

One company must never see another company's data. With a shared database, these rules are mandatory:

1. Every table holding company data has a non-null `tenant_id` column.
2. Postgres row-level security is switched on for those tables. The app sets the current tenant on each database connection, at the start of each request, from the signed-in user's session. It never takes the tenant from the request body or URL.
3. The app connects as a database role that cannot bypass row-level security. Only migrations and the super-admin control plane use a privileged role, and every privileged action goes to the staff audit log (SA-16).
4. Cache keys, file paths in S3, search documents and background jobs all include the `tenant_id`.
5. Automated isolation tests run on every release: create two companies and check that no API endpoint, search, export or report returns the other company's records. A failing test blocks the release.
6. A very large customer can later be moved to its own database with the same schema, without code changes.
7. Who may see or change a record (roles, ADM-05) is also enforced in Postgres: restrictive row-level policies call `crm_level(kind, action)`, which reads the person's roles live. Every list, count, search, board and report goes through those tables, so none can miss a rule. The API remembers the signed-in person for the whole request and the database layer sets `app.user_id` from it, so even queries that pass only the company run as that person. Work that belongs to the system (the public web form, timers, the assignment engine, number sequences, a hand-over that takes a record out of the person's reach) runs with `app.system = on` and sees the whole company. The API sets that flag itself when a call has no person, which today is only the unauthenticated web-form entry point and the purge timer: every signed-in request carries its person. Raw SQL with neither a person nor the flag sees nothing. A new entry point that runs work outside a request must pass the person or `system: true` on purpose.

## Launch scope

These are the PRD requirements we build before the first paying customer. Everything else in the PRD keeps its ID and moves to after launch.

| Area | In the launch | Moved to after launch |
|---|---|---|
| Sign-in and admin | ADM-01, 02, 03, 04, 05, 07, 08, 10, 11, 13, 15; SET-01 | — |
| CRM | CRM-01, 03, 04, 05, 06, 07, 08, 09, 11, 13, 14, 15, 17, 20 to 47 (full Bitrix24 CRM plan, docs/CRM-PLAN.md, approved 16 Dec 2026; workflows, custom record types and channels added 18 Dec 2026) | — |
| Tasks | TSK-01 to TSK-21 (full Bitrix24 tasks plan, docs/TASKS-PLAN.md, asked for by the owner 26 Dec 2026) | — |
| Chat and collaboration | COL-03 (messenger), COL-12 (notifications), COL-13 (search) | COL-01 (feed), COL-06 (calendar), COL-08 (drive) |
| HR | — | HR-01 (directory), HR-03 (clock-in and top-bar timer) |
| Mobile | Web app works on phones | MOB-01 to MOB-05 (native apps) |
| Super-admin | SA-01, 02, 03, 04, 05, 06, 07, 08, 09, 12, 13, 16 | — |
| Integrations | Payment gateway, email (sending and mailbox), SMS, WhatsApp Business Platform, telephony, e-signature (providers not chosen yet) | — |

The moved items are a proposal. Change this table to bring any of them back into the launch.

## Build order

1. **Base:** sign-in, companies, tenant isolation and its tests, users, roles, workspace layout (sidebar and top bar).
2. **CRM:** leads, deals and pipelines, contacts and companies, products, GST quotes and invoices, sales dashboard.
3. **Tasks:** tasks, projects, board view, task page.
4. **Chat:** messenger, notifications, Ctrl K search.
5. **Selling the product:** plans and billing, super-admin panel, backups.
