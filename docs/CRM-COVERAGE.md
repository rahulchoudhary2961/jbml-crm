# CRM coverage: Bitrix24 lead list (`crm-modules.md`) against our CRM

Updated 16 Dec 2026; role switches, stage permissions, change history and record-page boxes (26 Dec 2026) are tracked in [PENDING.md](PENDING.md) and [CRM-PLAN.md](CRM-PLAN.md). One row per part of `crm-modules.md`, with where we stand. **Built** means it works in the app and is tested. **Next** is queued, in the order below. **Provider** means it needs an outside service (phone, email, WhatsApp) and is built only up to that boundary. **Roles** waits on roles and permissions (ADM-05). **Skip** is Bitrix plumbing (its page cache, marketplace, old editors) that has no meaning in our stack.

The file describes only the Leads page. For Deals, Contacts and Invoices we apply the same list features (server-side lists, sorting, timeline, bulk actions, stages) and do not invent Bitrix behaviour the file does not describe.

## Leads page

| Bitrix24 part (section) | What it does | Status |
|---|---|---|
| Server filter, sort, paging, total (§3.2 to §3.4) | One page at a time; counts match | **Built** (CRM-03) |
| Click-to-sort headings, sort saved in views (§11.2) | | **Built** |
| Filter fields (§3.3): title, assigned, value, created, status, created by, modified by, moved by, activity counter, web form, tracking source | | **Built:** search, stage, source, owner, created dates. **Next:** value range, created by, modified by, web form, tracking source |
| Filter presets "in work", "closed", "my" (§3.3) | | **Built** as tabs In work, Closed, My leads |
| Counter chips: incoming, current (overdue and due today), all (§9.5) | | **Built** as overdue, due today, planned, no to-do (CRM-21). **Next:** "incoming" (not yet worked) |
| Stage bar on each row, stage dialogs (§2.6) | Click a stage; required fields and a failure reason asked first | **Built** (CRM-24) |
| Configurable stages with in work, won and lost (§2.6) | | **Built** (CRM-24) |
| Group action: change stage, assign, delete (§2.0, §2.3, §2.5) | | **Built**, "select all N matching", skips and names leads missing required fields |
| Group action: convert many leads (§2.5 batch conversion) | | **Built** (CRM-25) |
| Group action: merge selected leads (§2.17) | | **Built** (CRM-22): from a lead's duplicates, and from 2 to 20 selected rows |
| Group action: create a task for the selection (§2.3) | | **Built** (one task per lead, linked to it) |
| Group action: observers, make public, exclusion list, change category (§2.3) | | **Built:** observers (CRM-25), exclusion as "do not contact" (CRM-26). **Roles:** make public. Category does not apply (one lead pipeline) |
| Group action: edit selected rows in the grid (§2.2, §3.5) | Inline edit | **Next** |
| Group action: refresh accounting data, restart automation, whatsapp message, duplicate search page (§2.3) | | **Skip** (accounting), **Provider** (WhatsApp), automation is parity row 12, **Next** (duplicate search, below) |
| Group action: call list, add to segment, letter (§2.3, §2.10) | | **Provider** (telephony CRM-15, marketing CRM-16) |
| Row menu: view, edit, copy, delete, convert (§2.0) | | **Built** (open, copy, convert, do not contact, delete) |
| Create lead (§10.4) | | **Built** with duplicate warning (by any phone or email), client picker, salutation, first and last name, several typed phones and emails, address, source description and visible to everyone (CRM-28). **Next:** products on the lead, custom fields (CRM-PLAN phase 1) |
| Import and export (§2.0) | CSV and Excel | **Built:** import with duplicate checks; export every matching lead. **Next:** export all fields |
| Lead card timeline (§10.1, §11.1) | History, tasks, notes | **Built** (CRM-20) |
| Activity editor: call, meeting, email, to-do; complete, postpone, delete (§2.9, §2.10, §10.2) | Planned activities on a lead | **Next:** calls, meetings and email logged by hand, to-dos with reminders. **Provider:** sending email, click-to-call, recordings |
| Convert a lead (§2.16, §11.3) | Into contact, company, deal; pipeline choice; reuse existing | **Built** (CRM-05), any mix of contact, company and deal |
| History moves to the deal on convert (§11.3) | Open tasks closed or moved, timeline carried | **Built** (CRM-05) |
| Merge duplicates (§2.17, §9.6) | Manual merge | **Built.** Automatic background merge is **Skip** (Bitrix runs it as a scheduled job; ours is manual by design) |
| Duplicate checks on create (§7 `CrmDupController`) | | **Built** (CRM-01) |
| "N new leads" banner and cross-tab refresh (§3.6, §9.4) | | **Built** (CRM-23). Instant push: **Next** with Socket.IO (Phase 4) |
| Other users' edits show live (§3.6) | Bitrix itself does not push these either | **Skip** |
| Board view by stage, sort by id or last activity (§2.21) | | **Built:** board by stage (first 200 leads). **Next:** sort choice and "last activity" |
| Observers on a lead (§2.3) | People who follow a lead | **Built** (CRM-25) |
| Hover card on a lead (§2.18) | | **Next** (low priority) |
| Lead sources, source description, UTM and tracking fields (§10.4, §3.3) | | **Built:** source. **Next:** source description, UTM fields on web-form leads |
| Web forms (§2.26) | | **Built** (CRM-01) |
| Assignment rules (CRM-04) | | **Built** |
| Saved views (CRM-03) | | **Built** |
| Mini-card, toolbar, router, models, analytics beacons, tours, banners (§2.18 to §2.28) | | **Skip** (Bitrix UI plumbing). Our equivalents exist where they matter |
| Page cache, composite loader, localStorage bus, Pull sockets, REST placements, form loader, `eval` restriction (§2.1, §2.27, §4.4) | | **Skip** |
| Call and SIP click-to-call (§2.7 `CrmSipManager`) | | **Provider** (CRM-15). A plain `tel:` and WhatsApp link exist |
| Visit recorder, voice recording (§2.12) | | **Skip** (mobile, MOB) |
| Disk file attachments (§2.14) | | **Provider:** needs file storage (S3) |
| Lead mode, "simple CRM" switch (§2.7 `CrmLeadMode`) | | **Skip** |
| To-do reminders, ping offsets (§2.11) | | **Next** with to-dos |

## Order of work

1. Done: stages (CRM-24), timeline, server-side list, chips, merge, banner, row menu, convert choices, group actions (CRM-25, CRM-26).
2. Inline edit of selected rows.
3. Calls, meetings, emails and to-dos with reminders on the lead.
4. More filters (value range, created by, modified by, web form, tracking source) and the "incoming" chip.
5. Board sort by last activity; export all fields; source description and UTM fields.
6. The same list features on Deals, Contacts and Invoices.
