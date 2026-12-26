# CRM plan: full Bitrix24 CRM functionality

Draft, 16 Dec 2026. This plan covers everything the Bitrix24 CRM does, as described in its help centre, against what our CRM does today. Each item gets a PRD ID and priority.
- **New IDs:** CRM-27 to CRM-47 are proposals. They are not in `docs/PRD.md` yet and go in once this plan is approved (step 0).
- **Existing IDs:** rows marked "extends CRM-01", "CRM-09" and so on widen the acceptance criteria of a requirement already in the PRD.

`docs/CRM-COVERAGE.md` stays the detailed checklist for the Leads list page (`crm-modules.md`).

## Sources

**Read in full: 34 pages.**

| Source | Pages |
|---|---|
| Bitrix24 help centre (helpdesk.bitrix24.com/open/…) | 25766191 overview · 23477678 set-up · 11432910 workflow actions (46) · 19441484 documents · 24545552 automation rules · 24564704 triggers · 19890506 copy and move rules · 21509930 conditions · 21174186 time settings · 19487646 test mode · rule groups 25802595, 21756756, 22531546, 22396442, 21810590, 25846259, 25834667, 24369266 · trigger groups 21270284, 22400520, 24828772 · 23436088 leads · 11315016 deals · 20739996 pipelines · 20986600 tunnels · 19359866 convert a lead · 17720892 repeat leads and deals · 25198874 contacts · 25763843 companies · 22879716 item form · 21458972 universal activity · 18435900 counters · 16772374 focus mode · 7392957 exceptions · 23983130 estimates · 15494182 invoices · 14303190 products on items · 24127550 access permissions · 21656894 statuses and dropdowns · 24977144 CRM forms · 23390810 sales funnels |
| Blogs | bitrix24.in "automation actions", izaaptech automation guide, intervolgaru business processes |

**Could not be read:**
- intreface.com: the page returns 404.
- webmatrik.com and informunity.us: only the page titles came back.
- Help pages 6908975 and 22051064: both return 404.

Nothing in this plan depends on those pages.

## Where we stand

**Built:**
- **Leads:** stages, timeline, server-side list, to-do chips, merge, bulk actions, observers, do not contact, convert to any mix of contact, company and deal, web forms, assignment rules, saved views.
- **Deals:** pipelines with stages, probability and required fields; board, list, bulk actions and timeline.
- **Contacts and companies:** GSTIN, PAN, addresses, import and export, duplicate warnings.
- **Products:** HSN or SAC code, unit and GST rate.
- **Quotes and invoices:** GST, PDF, payments, UPI link.
- **Also:** tasks, sales dashboard, team invites and seats.

**Missing:**
- **Platform:** custom fields and form layouts, roles and permissions on CRM records, dropdown settings, recycle bin.
- **Lead and deal work:** a real activity model, counters, Activities and Calendar views, repeat leads and deals, tunnels, recurring deals.
- **Quotes and invoices:** stages and document templates.
- **Automation:** rules, triggers and workflows.
- **Custom record types:** Bitrix24's "smart processes".
- **Forms and reports:** the full CRM form editor and funnel reports.

## Decisions needed before building

1. **Scope.** `docs/ARCHITECTURE.md` limits launch to a smaller list. Automation, workflows, custom fields (ADM-13, P1), recurring deals and custom record types are outside it. You asked for the full CRM, so they are in this plan. Approving the plan means widening the launch scope table.
2. **Permissions come early (phase 2).** Bitrix24 decides with roles:
   - who sees which records, and the "visible to everyone" flag;
   - who may edit automation or the exceptions list;
   - who may export.

   ADM-05 is P0 and not built. Adding it later would mean reworking every list query.
3. **Exceptions don't delete records.** Bitrix24's "Add to exceptions" and its "Add customer to exceptions" rule **delete** the lead or deal, and its contact. We keep the record, flag it (CRM-26), and block new automatic leads from that phone number or email. The PRD wins over Bitrix24 here.
4. **AI features are not in the PRD:** call transcripts, speech analytics and AI repeat sales. They sit under "Not planned" until you decide.
5. **Providers.** On 18 Dec 2026 you chose to have all of them. The companies are not chosen yet, so each is built behind a provider interface with a test provider, and the real company is plugged in when named:
   - email sending and mailbox sync
   - SMS and WhatsApp
   - telephony
   - e-signature
   - Facebook and Google ad audiences

## The plan

Sizes are in weeks for one developer, including tests on the real database (tenant isolation included) and a browser check of all six screen states. Totals are at the end.

### Step 0. Paperwork (0.5 wk)

Add CRM-27 to CRM-47 to the PRD, widen the launch scope in ARCHITECTURE, and add these phases to ROADMAP.

### Phase 1. Record foundations (8 wk)

Everything later depends on these.

| ID | What | Pri | Wk | Done when |
|---|---|---|---|---|
| ADM-13 | **Custom fields** on leads, deals, contacts, companies, quotes and invoices. **Types:** text, number, money (₹), date, date and time, yes/no, list, multi-select list, person, link to a CRM record, address, URL. **Settings:** required at all stages or at chosen ones; visible only to chosen people; tooltip up to 250 characters; deleting a field deletes its data, after a warning. When a lead converts, its custom fields can be copied to new matching fields on the contact, company or deal | P0 (from P1) | 3 | A custom field shows in the form, list columns, filters, import, export, web forms and the API, and is kept on conversion |
| ADM-13 | **Form layout:** add, rename, reorder and delete sections (deleting a section hides its fields); show, hide and move fields; tabs can be hidden and reordered; one standard layout per record type, set by an admin; optional personal layouts; a separate layout per deal pipeline | P0 | 1.5 | Users see the admin's standard layout unless they may use their own |
| CRM-27 | **Dropdown lists and stage looks:** sources (defaults can be renamed, not deleted), contact types, company types, industries, company size, deal types, salutations, call results. Every stage gets an editable colour | P0 | 1 | A renamed source shows its new name everywhere, including on old records |
| CRM-28 | **Full person fields and client picker:** salutation, first and last name, several phone numbers and emails each with a type (work, mobile, home, other), address, source description, "visible to everyone". The New lead form gets a client picker that links an existing contact or company, which is how Bitrix24 creates a lead | P0 | 1.5 | Duplicate checks match any of a record's phone numbers or emails |
| CRM-29 | **Recycle bin** for leads, deals, contacts, companies, quotes and invoices: restore within 30 days with links and history intact, then purge. Deletion by automation also goes here | P1 | 1 | A restored deal has its timeline, products and contact link back |

## Phase 1: what is built and what is not

Built 16 Dec 2026, with tests on the real database and a browser check of each part.

**Built**
- **Dropdown lists and stage colours (CRM-27):** eight lists; a rename reaches leads, deals, assignment rules and saved views in one transaction; stage colours on lead stages and deal pipeline stages.
- **Person fields and client picker (CRM-28):** salutation, first and last name, up to 10 typed phones and emails, address, source description and visible to everyone, on leads and contacts. Duplicates are found by any phone or email.
- **Custom fields (ADM-13):** 12 types on six kinds of record; required on every save or at a stage (leads and deals); private to chosen people; a lead's values carry onto the contact, company and deal it becomes (an admin can have the missing fields created); import by column name, export, list columns, filters and sorting on leads; list columns and export on deals; export on contacts and companies; the quote's values carry onto its invoice.
- **Form layouts (ADM-13):** lead, contact, company and deal-page forms; the company layout, a layout per deal pipeline, and a personal layout when allowed.
- **Recycle bin (CRM-29):** leads, deals, contacts, companies and quotes.
- **Settings are for the owner and admins** (a shared check), including lead stages, which anyone could change before.

**Not built in phase 1, and where it goes**
- Custom fields in the public web form: phase 5 (the form editor picks any field).
- Custom field columns, filters and import for contacts, companies, quotes and invoices, and filters on deals: phase 3 (CRM-34), when those lists become server-side.
- Layouts on the new-deal dialog and the quote and invoice editor, and hiding or reordering tabs and boxes on record pages, were added later (ADM-13; the last on 26 Dec 2026, migration 139). Fields and boxes are moved with buttons, not by dragging.
- Several phones and emails on companies, and import of extra phone numbers: the company has one phone, and the CSV import has one phone and one email column.
- Invoices (not quotes) are cancelled, not binned, so numbering stays consecutive. Pipelines, products and tasks are not binned. A merged lead is destroyed on purpose: its history moves to the kept lead.
- A custom field required on every save is not enforced for leads that arrive through the public web form, because that form cannot show the field yet. The lead must have it the next time someone edits it.
- Deal pipelines and their stages can still be edited by any member; only the settings added or tightened in phase 1 are owner and admin only. Roles in phase 2 close this.
- Converting a lead does not check deal custom fields that are required on every save (the same gap as the web form).
- A custom field made required on every save stops existing records being saved from their forms until it is filled in, as in Bitrix24. The field dialog says so.
- A link to a record in the bin opens "not found": a converted lead's contact or deal link, and tasks linked to a binned lead, until it is restored.
- Row-level "visible to everyone" is stored and shown, but only takes effect with roles (phase 2).

### Phase 2. Roles and permissions for CRM (4 wk)

**ADM-05, P0.** Done when every list, search result, board, export, report and API reply obeys the role, and a change applies within 1 minute (the existing criterion).

- **Actions per record type:** read, add, edit, edit as observer, delete, export, import, use own form layout, manage automation, see stage totals, move to stage.
- **Access levels:** none, own, own department, department and sub-departments, records marked visible to everyone, all.
- **Where rules attach:**
  - deal permissions are set per pipeline;
  - leads, deals, quotes and invoices can override a permission per stage (by default a stage inherits);
  - converting needs "add" on each record type the lead creates.
- **Settings permissions:** pipelines, stages, fields, delete fields, standard layout, automation, CRM settings, exceptions, sales plan, history.
- **Default roles:** Administrator, and Employee (own records only).
- **Several roles:** the highest access level applies.

## Phase 2: what is built and what is not

Built 16 Dec 2026, with tests on the real database, a check over real HTTP requests and a browser check.

**Built**
- **Roles (ADM-05):** three starting roles per company: Administrator, Sales manager (everything) and Employee (own records only, the default). A person can hold several roles; the highest level wins. Owners and admins always reach everything. New custom roles are copies of any role. The PRD lists nine starting roles; the other six (accountant, HR manager and so on) belong to modules that are not built yet (ADM-06).
- **Levels:** none, own, own and shared (records marked visible to everyone), all, for view, edit and delete on leads, deals, contacts, companies, quotes and invoices; add, import and export are yes or no.
- **Enforced in the database:** restrictive row-level policies call `crm_level()`, so every list, count, search result, board, dashboard figure and API reply obeys the role, including queries written before roles existed. A record outside the role is a 404, not a 403, so it does not reveal that it exists. A role change applies on the next request (nothing is cached).
- **Actions:** adding is checked on every create (lead, deal, contact, company, quote, invoice) and on each record a conversion creates; import is checked on lead and contact import; moving a record to the recycle bin needs the delete level on that record.
- **Settings rights:** pipelines, stages, custom fields, delete custom fields, the standard layout, automation (assignment rules) and other CRM settings (dropdown lists) are each a yes-or-no right on a role. Owners and admins have them all. This closes the gap phase 1 left: deal pipelines and stages could be edited by any member.
- **Handing over:** a person may give their own record to a colleague, in one record or in bulk, and cannot take or move anyone else's: the records are locked under the person's scope first, then the change runs on exactly those. Merging leads needs the delete level on the merged ones.
- **History, lines and payments:** these have no role rule of their own; they are reachable only through the record, which a person must be allowed to see (tested for lead and deal history, notes, observers, quote lines and the related lists).
- **Duplicates:** the warning checks the whole company but shows a person only that a lead outside their role exists and who has it.
- **Company-wide work:** quote and invoice numbers, removing a stage or pipeline, renaming a dropdown value, deleting a custom field and handing over a leaver's work see the whole company whoever starts them.
- **Screens:** Settings, Roles and permissions (a table of levels, the settings rights, who holds each role); Add, Import, Export and Edit pipeline buttons are hidden when the role does not allow them.
- **Existing companies keep today's access:** their members were made Sales managers when this was installed. Only people invited from now on start as Employees. An owner changes anyone's role on the Roles page.

**Not built in phase 2, and where it goes**
- **Department level:** there are no departments yet (ADM-07). When they exist, a level between own and all is added.
- **Permissions per deal pipeline and per stage** for leads, deals, quotes and invoices: built (pipelines 21 Dec 2026; stages 26 Dec 2026, migrations 137 and 138).
- **Edit as observer, move to stage, own form layout and manage-automation per kind of record:** built 26 Dec 2026, enforced in the database (migrations 137 and 138). A change history page for people with that right was added with them (ADM-10).
- **Rights with no feature behind them yet:** see stage totals, sales plan, exceptions and full history are stored on a role but nothing checks them until the stage totals (CRM-32), sales plan and activity log (ADM-10) exist.
- **Export:** lists are limited to what the person may view, and since CRM-34 the file is made by the server, which refuses it without the export right.
- **Who owns contacts and companies:** the owner is the person who created the record (existing ones belong to the company owner). There is no screen to change it yet, and "visible to everyone" has no toggle on deals, companies and quotes (it defaults to yes).
- **Duplicate checks when converting** and in the contact and company forms warn only about records the person can see.
- **Tasks:** roles for tasks and projects (also ADM-05) are not part of the CRM plan and are not built.
- **Hydration warning (development):** pages that read the signed-in person from the shared cache (`useMe`) can log a React hydration warning, because the server renders "loading" and the browser may already hold the person. It shows on the new Roles page too, and on the existing settings pages. The fix is in `useMe`, not in this phase.

### Phase 3. Lead and deal work (14 wk)

**Built so far:** CRM-30, CRM-31, CRM-32 and CRM-33, 18 Dec 2026. See "what is built and what is not" under each, below the table.

| ID | What | Pri | Wk | Done when |
|---|---|---|---|---|
| CRM-30 | **Repeat leads and deals.** A lead is a repeat lead when it is linked to an existing contact or company, either picked by hand or because an enquiry arrived from known details (even if the old lead was closed as lost). A deal is a "repeat enquiry" when the client has no won deal yet, and a "repeat deal" when they have one. Filters for both. A setting chooses between creating repeat leads (default) and adding new enquiries to the existing record. A repeat lead converts only into a deal | P0 | 1.5 | A second web-form enquiry from a known phone number creates a repeat lead linked to that contact |
| CRM-31 | **Activities:** calls, meetings, to-dos and manually logged emails on any record. **Fields:** title (default "Contact customer"), description, deadline (default 3 days ahead), one or more reminders (preset or custom time), colour, "add to calendar", customers involved, colleagues invited, address, video-call link. **Options:** "complete automatically when the stage changes". **Actions:** complete, postpone, delete. **Incoming items** (missed call, email, chat, payment received) have no deadline and stay open until done. File attachments wait on file storage | P0 | 2.5 | A reminder reaches the owner at its time (IST), and every activity shows on the record's timeline |
| CRM-32 | **Counters and focus.** Incoming counter: open incoming items. Planned counter: overdue items, and items due within 15 minutes (the window is a setting). Managers see each person's counters. A record with a new incoming item, or a comment from someone other than its owner, moves to the top of its board column and list | P0 | 1 | Each counter's number equals the records its filter shows |
| CRM-33 | **Activities and Calendar views** for leads and deals. The Activities view groups records by next activity: overdue, today, this week, next week, later, none. The Calendar view places records on a date field | P1 | 1.5 | Moving a card in the Activities view changes the activity's deadline |
| CRM-34 | **The same list on every record:** inline edit, server-side list, sort, timeline, bulk actions and saved views for deals, contacts, companies, quotes and invoices. Contacts and companies also get a "Dependencies" tab (all linked records) and an "include in export" flag. Plus the lead items still open: inline edit; value, created-by and modified-by filters; UTM fields; export all fields | P0 | 4 | Each list stays correct past 10,000 records |
| CRM-35 | **Exceptions list:** phone numbers and emails (one per line, optional comment) that never create a lead or deal automatically from email or calls. As in Bitrix24, web forms and chats are not blocked, and replies to existing email threads are still logged. Entries are added from settings or from a record ("do not contact" also adds its phone number and email). The list can be searched and entries removed. Editing it is set by role | P1 | 1 | An email from a listed address creates no lead |
| CRM-36 | **Pipelines, more:** deal permissions set per pipeline on each role (the phase 2 gap; the Bitrix24 overview names it). Copy a pipeline with its stages, permissions and layout. The default pipeline can't be deleted. A pipeline can't be deleted while it holds deals, including deals in the recycle bin. Tunnels are in phase 7 | P1 | 0.5 | A copied pipeline works with no further set-up |
| CRM-37 | **Recurring deals:** a deal template that creates a new deal on a schedule (every N days, weeks or months, from a start date, until an end date or a set number of runs) | P1 | 1 | The monthly deal appears on its date (IST), and a missed run is never created twice |
| CRM-38 | **CRM mode:** with leads (classic), or without leads, where every enquiry becomes a deal with a contact or company. Switching keeps all data | P2 | 1 | In "without leads" mode a web form creates a deal and no lead |

#### CRM-30: what is built and what is not

- **Repeat lead:** a lead linked to a contact or company. It is worked out from the link, so it is the same for everyone. A list filter, a badge, and a notice on the lead say so.
- **Known client:** a web-form enquiry whose phone or email matches a contact (any phone or email on it, in any format) is linked to that contact and its company. The match ignores contacts in the recycle bin and other companies. When several match, the most recently changed contact wins. A match with an earlier lead only is a duplicate, not a repeat.
- **Convert:** a repeat lead converts only into a deal for its client. No contact or company is created, and a person whose role cannot see the client can still convert their own repeat lead.
- **Deal labels:** a deal is a repeat deal when its client had already won a deal on the day it was created (the win date counts, not the other deal's creation date), and a repeat enquiry when it came from a repeat lead and the client had none. It is decided once, company-wide, when the deal is saved or its client changes, and stored. So an Employee and a manager see the same label, and winning a later deal never relabels an earlier one. The deals board has a filter and a badge; the deal page shows a chip.
- **Setting:** Settings → CRM settings. On (default): a repeat lead. Off: the enquiry is added to the client's open deal, else their open lead, with a timeline entry and a notification to its owner; with nothing open it makes an ordinary new lead. Needs the CRM settings right to change.
- **Owner of a repeat lead:** the assignment rules, as for any new web lead. Bitrix24's help page does not say who owns a repeat lead.
- **Existing data:** every lead where someone had already picked a client by hand is now a repeat lead, so its convert dialog offers only a deal. Bulk convert follows the same rule.
- **Not done:**
  - Bitrix24's third option (a "legacy" mode that adds the enquiry to the contact's form after a qualified lead) is not built.
  - Leads created by hand, by import or by merge are linked only when a person picks the client. Only the web form links by phone or email, because that is the only automatic channel today. Email and calls link the same way when they arrive (phase 9).
  - A deal's repeat filter works on the pipeline board only. The full server-side deal list comes with CRM-34.

#### CRM-31: what is built and what is not

- **Model:** a new table, not the Tasks module and not the timeline history. An activity has a kind (call, meeting, to-do, email, or "incoming"), a subject (default "Contact customer"), a description, a deadline (default 3 days ahead, IST), the person responsible, a colour, an address, a video link, "add to calendar", "complete automatically when the stage changes", customers involved and colleagues invited.
- **Reminders:** up to 5 per activity, as minutes before the deadline (presets: at the time, 15 minutes, 1 hour, 1 day, or any custom time up to 30 days). A database function claims each due reminder once and tells the person responsible at that moment, in the app. It runs every 30 seconds from the API. Nothing is sent for a finished activity, a deleted or binned record, or someone who has left. A reminder more than a week late is dropped, and one whose time had already passed when it was set is never sent late. Postponing moves the reminders with the deadline.
- **Actions:** add, edit, complete, postpone (by an hour, a day, 3 days, a week, or to a date) and delete. "It already happened" logs one as done with no reminders. Each action is a line on a lead's or deal's timeline.
- **Incoming items:** no deadline, open until someone completes them. Made for an enquiry added to an open deal or lead (CRM-30) and for a payment that arrives with no person behind it (later, a gateway). A payment a person records by hand leaves none. They go to the record's owner while that person is still in the company, else to the company owner. Missed calls, emails and chats wait on providers.
- **Hand-over:** when a record's owner changes (a hand-over, a bulk assignment, an assignment rule, a merge that takes the other lead's owner), its open activities that were with the old owner move to the new one. Ones given to someone else stay. Deactivating someone with a hand-over also moves their open activities on records they did not own.
- **Read-only access:** a role that reads every record but edits only its own sees the activities and gets a clear "you can see this record but not change it" when adding to someone else's.
- **Who sees and changes them:** an activity is visible exactly when its record is, through the record's own row-level security, so an Employee sees activities only on their own records and another company sees none. Adding, editing, completing, postponing or deleting needs the right to edit the record. Others get "not found".
- **Automatic completion:** a database trigger on a lead's status and a deal's stage, so a bulk move, a board drag, a merge and later an automation rule all complete the flagged activities.
- **Merge and convert:** a merge moves the merged leads' activities to the kept lead before deleting them. Converting moves open activities to the deal (or the contact, or the company); finished ones stay on the lead.
- **Counters:** a lead's open to-dos now count its open activities as well as its tasks, so a lead with only an activity is not "idle". An open incoming item keeps a lead from being idle and is not a to-do.
- **Limit:** a record holds at most 200 open activities (the "limit reached" state).
- **Where:** a panel on a lead, a deal, a contact and a company. Quotes and invoices are supported by the API and the payment item, but have no panel yet.
- **Not done:**
  - **Calendar:** "add to calendar" is a stored flag. It takes effect with the personal calendar (COL-06), which is after launch. The Calendar view of CRM-33 is something else: it places records on a date field.
  - **Files:** attachments wait on file storage.
  - **Other channels:** reminders are in-app notifications only. Email, SMS and WhatsApp reminders wait on providers.
  - **Scheduler:** the 30-second timer runs inside the API and moves to the queue worker in phase 7.
  - **Customers:** the form picks one customer; the API accepts up to 20.
  - **Reopen and repeat:** there is no reopening a done activity and no repeating activity.
  - **Timelines:** contacts and companies show the activity list, not a history, until CRM-34.
  - **Tasks:** existing tasks linked to records stay as tasks and are not converted.
  - **Visibility:** someone given an activity on a record they cannot see will not see it, because it follows the record.
  - **Invoice panel:** quotes and invoices have no activities panel yet. It comes with the payment gateway or CRM-39, which is when incoming payments start to appear.
  - **Two ways to log:** the deal page keeps its older "Log activity" note box, which also logs WhatsApp messages. The new panel's "It already happened" logs a call, meeting, to-do or email as a done activity.

#### CRM-32: what is built and what is not

- **Counters:** Incoming (an open incoming item), Planned (a to-do overdue or due within the company's window, 15 minutes until changed in Settings → CRM settings, 1 to 1440), Overdue, Due today, Upcoming (a to-do for later, formerly "Planned") and No to-do. A to-do is an open task linked to the record or an open activity. Only records still being worked count: leads in an "in work" stage, open deals.
- **Per person:** the chips count one person's records, as Bitrix24's do: the person in the Owner filter, else the one asking. Choosing a chip also sets that person as the owner, so the number is exactly the list it opens (tested for every chip, for several people and viewers). Roles that read every lead get a picker for whose items to count and an "Everyone's counters" table, one row per person, each number opening that person's list. "Their people" is everyone until departments exist. An Employee sees only their own.
- **Deals:** the board's chips use flags the server works out for each open deal, so the browser never decides what "due soon" means.
- **Focus:** a lead or deal gets a "needs attention" badge and moves to the top of its list (under the default sort only; a sort the person chose is never overridden) and of its board column when a new incoming item arrives or someone other than its owner writes a note. It leaves focus when the owner responds (writes a note, schedules an activity) or the last incoming item is finished or deleted. Converting a lead does not put the new deal in focus for the history copied onto it.
- **Old links:** the earlier "planned" id (a to-do for later) is now "pending" and still works, including in saved views, which a migration rewrote. Saved views also keep the repeat-lead and do-not-contact filters now.
- **Refresh:** the list and board reload every minute and when the tab comes back. There are no sockets yet.
- **How fast:** at 10,000 leads and 20,000 activities the list takes about 0.4 s for a manager and the per-person table 70 ms. Two things made that so:
  - **JIT off:** PostgreSQL's just-in-time compiler spent about 30 s compiling a counters query that runs in 0.4 s without it, because row-level security gives every query hundreds of sub-plans. The API now opens connections with JIT off, and the app's role is set to it.
  - **Stored summaries:** each lead and deal keeps its open to-do deadlines and incoming count (migration 045), kept current by triggers on tasks and activities. Counters read those columns, with no joins. Reading the source rows per record had made the list 0.6 to 0.9 s and the table 1.3 to 1.7 s. A test checks that the summaries equal the source rows after every kind of change, and another that no counter's plan touches the source tables.
- **Not done:**
  - **Live updates:** counters refresh by polling, not by push.
  - **Departments:** no "my people" until departments exist (ADM-07).
  - **Quotes and invoices:** no counters on them yet; they come with their stages (CRM-39).
  - **Clearing focus on opening:** opening a record does not take it out of focus; only the owner responding does.
  - **Lead board:** the lead board shows no "needs attention" badge yet (the list does).
  - **Private-project tasks:** a record's stored summary counts every open task linked to it, whoever may see the task, so a task in a private project counts in the chips and the "1 to-do" badge for people who cannot open it. That the record has a to-do is visible; its title and details are not.
  - **JIT:** the API turns JIT off in every transaction, not by a connection option, so a connection pooler cannot refuse it or mix sessions. The role setting in migration 044 is a backstop and cannot fail a deploy.

#### CRM-33: what is built and what is not

- **Activities view** (leads and deals): six columns by where a record's earliest dated open to-do falls, in India time with weeks Monday to Sunday: Overdue, Today, This week (after today until Sunday, so empty on a Sunday), Next week, Later, and No to-do. A record with no dated to-do is under No to-do (an open incoming item shows as a "needs attention" badge, not a column). Only records still being worked appear. Leads are loaded by the server a page per column with the list's own filters, so a column's number is its cards; deals carry their column from the server.
- **Dragging a card:** moves the record's earliest open to-do to the column, keeping its time of day (default 10:00). Today keeps the time if it is still ahead, else the next hour, still today. This week lands tomorrow, next week on Monday, later on the Monday after. It goes through the same postpone path as everywhere else, so reminders move with it, the timeline records it ("Rescheduled" when earlier, "Postponed" when later) and the right to edit the record is checked. Every card also has a "Move to" list, the same action for the keyboard.
- **Refused:** into Overdue (the past) and into No to-do ("finish or delete its to-do"); into This week on a Sunday; by someone who cannot see the record (not found) or can see but not edit it (a clear 403); and when the earliest to-do is a task, which is changed on the task.
- **A card with no dated to-do** gets a "Contact customer" to-do on that day, for the record's owner. That is our rule; Bitrix24's notes do not say.
- **Calendar view** (leads and deals): a month grid, Monday first, in India time, with a "place by" choice: created date, next to-do, the deal's expected close date, or a date field the company made. A day shows its first four records and "+N more", which opens the whole day. Each day's number is the list for that day. Leads load only the visible month, by the server; deals use the board's data. A close date or a date custom field can be dragged to another day to change it.
- **Saved views** can open either layout.
- **Not done:**
  - **Touch:** dragging works with a mouse; on a phone use the "Move to" list. Calendar chips have no keyboard move yet.
  - **Time fields:** a date-and-time custom field is shown on the calendar but cannot be dragged, because moving it would have to choose a time.
  - **Tasks:** a card whose next to-do is a Tasks-module task cannot be moved here.
  - **Range:** the calendar asks for at most about two months at a time.
  - **Personal calendar:** merging meetings into a personal calendar is COL-06, after launch.

#### CRM-34: progress (built in slices; each is committed and tested)

Built so far:
- **Shared pieces:** the filter and sort SQL for custom fields, and the value checks every list uses, moved into one module that leads and deals share. The lead list's Activities view now loads all six columns in one request and keeps what "Show more" opened across refreshes.
- **Deals, server-side:** one filtered, sorted, paged list (search by name, company, contact or source; owner, stage, close dates, repeat kind, chips, Activities column, calendar day; sort by any column or custom field) with the chips' counts, the real total, and, for roles with the "stage totals" right, the value and weighted value of everything that matches. The board loads a stage at a time with each stage's true total and value, and "Show more" per stage; it no longer loads a whole pipeline. The Activities and Calendar views read the server. Bulk actions can apply to "all N matching" up to 5,000. A page past the end still reports the total. An Employee sees only their own deals and no totals.
- **Export** of deals fetches every page that matches (up to 10,000) and writes the file in the browser. Server-side export for every list is a later slice.
- **Contacts and companies, server-side:** two list endpoints filter, sort and page in the database (search by name, email, phone digits in any format, company, title, GSTIN, industry; owner, company, source, created range in India days, company type, size and state; sort by any column, the people count, or a custom field). The screen pages 50 at a time with sortable headings, an owner filter, saved views, a side panel that fetches the open record by id (so a record on page 40 opens from a link), and bulk "hand over" and "delete" that can apply to everything a filter matches (up to 5,000). A role may change only the records it may edit; the rest are named and left. Each person and company has an "Include in exports" flag, and the export leaves flagged ones out and says how many. The company field of the contact form is a typeahead, not a list of every company.
- **Dependencies:** the side panel of a person or company lists linked deals, quotes and invoices, leads that name them as their client, tasks, a company's people, and the lead it came from, hiding what the person may not see.
- **Saved views** now exist for contacts, companies, quotes and invoices.
- **Quotes and invoices:** `GET /invoices/list` filters, sorts and pages in the database and returns the money tiles (outstanding, overdue, paid this month, billed) for everything that matches; `POST /invoices/bulk` hands over or deletes by ids or by filter (only quotes can be deleted; invoices are skipped and counted). Overdue is judged on the India date. The customer field of the editor is a typeahead (`ContactSelect`), not a list of the first 1,000 contacts. The deal form and deal page still use the capped `/contacts` and `/companies` dropdowns.

- **Timelines** for contacts, companies, quotes and invoices (migration 048, `crm_history`). One table with a foreign key per parent (exactly one set); a line is visible exactly when its parent is, because the parent's own policies apply inside a restrictive policy. Changes are written by triggers, so bulk assign, hand-over, import and the services all leave lines with the right actor (`crm_uid()`): created, owner changes, field-by-field edits, invoice status and payment status, each payment, restored from the bin. Notes and logged calls, meetings, emails and WhatsApp messages are added through `POST /history/:type/:id` (needs the right to change the record); `GET` pages by a (time, id) cursor, fifty at a time. Scheduled activities leave a line too. History cannot be edited or deleted by the app (SELECT and INSERT only); the recycle bin soft-deletes, so history survives delete and restore. Contacts and companies have no merge yet, so there is no "merged from" line. Moving a record to the bin leaves a "deleted" line (migration 049). A contact's company is stored as its id and named when the timeline is read, so a company the reader cannot see is not named. Shown in the side panel of a person or company and in the quote and invoice editor (which now also lists its activities).
- The client picker (`/contacts/clients`) was checked: an Employee with "own" access gets only their own contacts.

- **Server-side export** for all six lists (`GET /exports/:kind`, kind = leads, deals, contacts, companies, quotes, invoices). The export right is checked on the server, not only on the button (before this, anyone who could read a list could pull it page by page and build the file). The file uses the list's own filters and the person's reach, adds only the custom fields that person may see (with readable values: choice labels, people's names, linked records' names), leaves out records marked "do not include in export" and counts them, and is cut at 20,000 rows with a note saying so. The export reads 2,000 rows per query (the screen's lists stay at 200): 10,000 leads export in about 5 seconds, 10,000 contacts in about 1.3. Dates are DD MMM YYYY in IST, money is rupees with two decimals so spreadsheets read it as numbers, and cells that start like a formula are written as text (CSV injection). The lead file now carries every standard field (title, city, state, website, expected value, lost reason).

- **Inline edit** on all six lists (shared `InlineCell`: pencil on hover or focus, Enter or leaving the field saves, Escape cancels, one save at a time, and a refused save puts the value back and shows the server's reason under the cell). Every list row carries `can_edit`, worked out by the same rule as the database's edit policy (`canEditSql`), plus "not converted" for leads and "not cancelled or paid into" for invoices, so a pencil appears exactly where the save would work. A save sends one field through the record's own update (same checks, required fields, history lines); the owner of a contact, company or invoice changes through the bulk hand-over check. Editable cells: leads: company, city, owner, expected value, custom fields; deals: value, win %, owner, expected close, custom fields; contacts: title, owner; companies: GSTIN, industry, phone, owner; invoices: due date, owner. Stage and status stay on the stage bar, board and record page (they handle required-at-stage fields and the won or lost reason). Phones and emails stay in the form, because a record can have several. Custom fields of several choices, a person, a linked record, an address or a time keep their form editor.
- A save on a record the person can see but not change now answers 403 with a reason ("your role does not let you change it") instead of "not found", for leads, deals, contacts, companies and invoices.

- **Lead leftovers** (migration 050). Leads now keep who added them and who last changed their details (`created_by`, `updated_by`, set by a trigger from the signed-in person, so import, bulk actions and every other path fill them; a web form or a job leaves "added by" empty). "Changed by" moves only when the lead's own details change: counters, focus flags, derived search keys and the recycle bin do not count, and a job with nobody behind it does not take the credit. Existing leads were filled from their timeline. Five UTM tags (source, medium, campaign, content, term) can be set on the lead form, are stored from a web form's link (`?utm_source=…`), show in the lead panel and as list columns, and are searchable. The lead list gets a "More filters" box: expected value from and up to (₹, both ends included), added by, last changed by (a person, "a web form or a job", or anyone) and UTM source, medium and campaign (whole value, any case). All of these work with bulk actions by filter, saved views and export. The lead export now carries every standard field (address, source description, notes, added by, changed by and the UTM tags).

CRM-34 is complete: server-side lists, sort, timelines, bulk actions, saved views, inline edit and export on all six lists, Dependencies tabs, the "include in export" flag, and the lead leftovers.

**Lead list parity pass (CRM-03, CRM-05, CRM-21, CRM-25, CRM-34):** the lead, deal, contact and company lists now have row menus and bulk "visible to everyone"; people's names filter the list on click; deals and contacts refresh across tabs; deals, contacts and companies gained bulk "create task"; leads and deals show a hover card built from the row already loaded; the deal list sorts by heading and changes stage in place. A lead converts from its stage bar and into any existing contact or company the person can see; bulk convert asks for the pipeline. Background refresh no longer adds other people's new leads to the list; the banner does. Open to-dos still move to the deal (CRM-05), unlike Bitrix24, which closes them. Call lists, segments, letters, WhatsApp and click-to-call still need an outside provider; `.xlsx` export, batch cancel and column reorder are not built.

### CRM-36: what is built
- **Deal permissions per pipeline** (migrations 052, 053; Settings → Roles → "Deals by pipeline"). A role's general deal row still applies to every pipeline; for any pipeline a role can override view, add, edit, delete, export or import ("As above" takes the override off). A person with several roles gets the highest level any of them gives, pipeline by pipeline. Pipelines the person cannot view are left out of their pipeline lists (people who manage pipelines still see them), and "New deal" is hidden in a pipeline where adding is not allowed.
- **How it is enforced:** the deal row-security policies ask `crm_deal_levels(action)`, which works out the person's level for every pipeline once per statement, so a list of 10,000 deals still returns a page in about 40 ms. Deals are created company-wide (the person may give the new deal to someone else), so adding is also checked as the person in `requirePipelineAdd`, for new deals and for lead conversion. Inline-edit flags (`can_edit`), moving a deal to the recycle bin and recurring-deal templates follow the same per-pipeline levels. `crm_level('deal', …)` now answers "does the person have this right in any pipeline", which the services use as a first gate.
- **Copy pipeline** ("Copy pipeline" in the pipeline dialog, `POST /deals/pipelines/:id/copy`): the stages (names, order, probability, required fields, colours), the roles' permissions for the pipeline, the company's form layout for it (not personal layouts), and the custom fields that are required at one of its stages (also required at the copy's matching stage). The copy starts empty, is not the default, counts against the plan's pipeline limit (402 beyond).
- **Delete rules:** the default pipeline cannot be deleted (make another the default first); a pipeline cannot be deleted while it holds deals, including deals in the recycle bin (this one already held).
- Not done: moving a deal into another pipeline is not yet checked against that pipeline's "add" level (deals cannot change pipeline from the screens today).

### CRM-09: what is built (products on records)
- **Lines** on leads and deals in one table, `record_products` (migration 075). A line is visible exactly when its parent is; changing it needs the right to edit the parent, including the deal's pipeline level. Max 100 lines per record.
- **Maths** (`common/gst.ts`, the same functions invoices use): gross = round(quantity × price), discount = round(gross × % / 100), net = gross − discount, tax = round(net × rate / 100), split CGST/SGST or IGST by place of supply. Tax is added on top, never included in the price. A quote made from a deal has the deal's subtotal, tax and total to the paisa.
- **Amount:** a deal's value (or a lead's expected value) follows the lines' total including GST until someone types an amount; a trigger marks it "set by hand" and "Use the products total" switches it back (migrations 075–077).
- **Screens:** product table on the deal page and the lead panel, with add from the catalogue or a free line (when allowed), inline edits and a live total. Per-person columns, with an admin "apply to everyone" for the layout right. Setting "allow product lines that are not in the catalogue" (on by default).
- **Purchase price:** a new `purchase_price` right (Administrator, owners, admins) controls who sees or sets the price and margin.
- **Quotes, conversion, merge:** a quote or invoice made from a deal carries every line (with a one-line fallback for a deal with no lines); lead conversion moves the lines to the deal; a lead merge moves them to the kept lead.
- Not yet: recurring-deal copies do not copy product lines.

### CRM-40: what is built (documents from templates)
- **Documents** on a quote, an invoice or a deal: a list (name, template, date in IST, who made it) with PDF, DOCX, print, copy public link, turn off link, and delete. "New document" fills a preview from the record and the company details, and the text can be edited before saving. Saving stores the text, the PDF and the DOCX, and writes "Document 'X' saved" on the timeline.
- **Templates:** four built-ins (Quotation, Tax invoice, Proforma invoice and Commercial proposal for deals), and the company's own, either as text with `{{merge fields}}` (the CRM-41 syntax) or an uploaded DOCX (fields Word splits across runs still fill). A template chooses which company details, logo, stamp, signature and bank accounts print, and for invoices whether a UPI QR code prints.
- **Company details:** several bank accounts (one default), logo, stamp, signature and signatory name, in Settings → Company profile. Only people with the CRM settings right read or change them.
- **Content:** every line with HSN/SAC, quantity, rate, GST % and amount; the GST split from the record's stored totals (never recomputed); the total in ₹ and in words (Indian system). A deal's document prints its product lines.
- **Public link:** a long random token per document gives its PDF at `/public/documents/:token`, with no sign-in and a rate limit. Turning it off is permanent. A record in the recycle bin, another company, or a wrong token all get the same "not found".
- **Rights:** producing a document needs the right to read the record; saving, deleting and changing the link need the right to change it, including per-pipeline deal permissions.
- **Files** go through a storage interface (default: Postgres, 5 MB per file) so S3 can replace it later.
- Not yet: sending by email, SMS or WhatsApp (waits on providers), a viewer page for the link, and DOCX-to-PDF conversion (an uploaded DOCX template's PDF uses the standard layout).

### CRM-01: what is built (web forms)
- **Settings → Web forms** builds a form for the website. Each form creates a lead, a deal with its contact and company, or a quote with its client (a lead form becomes a deal while leads are off). Fields come from the standard and public custom fields of those records, each with label, hint, default, required, several values for phones and emails, and a show rule on an earlier answer. The server checks every answer and ignores hidden ones.
- **Duplicates:** allow, replace, merge (fills only empty fields), or add to the client's open deal. Matching is by phone, email and GSTIN, inside the company.
- **Consent:** the exact text, its version and the time are stored and shown on the timeline; a submission without required consent is refused.
- **Every submission** is logged once on the record it touched, with all answers, the form, page tags and consent.
- **Owners:** a round-robin queue that skips inactive people and anyone away today (IST), then falls back to the assignment rules.
- **Protection:** honeypot, a rate limit, and reCAPTCHA when `RECAPTCHA_SECRET` is set (the builder says so when it is not).
- **After sending:** a message, a redirect (http or https only) or a cleared form. English and Hindi built-in texts, light or dark theme, a fixed accent palette, optional "Powered by", and an embed script.
- Old four-field forms keep working. Not yet: callback (telephony) and Facebook lead ads, which wait on providers.

**Added 26 Dec 2026** (migration 204):

- **Two more things a form makes:** only the client (contact, company or both), or an item of one of our own record types: always a new item, linked to its client. When that type is deleted, the form closes until another is chosen.
- **"Use the client’s active deal"** next to replace and merge: the open deal made last takes the answers. Merge fills its empty fields, replace sets them.
- **Personal links:** made from the ⋯ menu of a deal, valid for 14 days. The page gets only the first name, surname and company name, and only where the form uses them. Answers are saved on that deal: only its empty fields, unless the form says replace. Only a fingerprint of the secret is stored. Sending the link by an automation rule waits on the email and message providers.
- **Google Analytics:** a measurement ID only (G-…), never a script. If the form asks for consent, it loads after the box is ticked.
- **Kept as before, unlike the Bitrix24 page:** one matching phone or email is enough to count as a duplicate (Bitrix24 needs two of three); merge leaves filled phones and emails alone, and replace writes over the whole list, where Bitrix24 adds the new ones as extra entries. There is no middle name field.
- **Not built:** custom fonts, background pictures, and colours for single elements.

### CRM-38: what is built
- **CRM mode** (migration 054; Settings → CRM settings → "How you work with new enquiries"; needs the CRM settings right). *With leads* (classic, the default): unchanged. *Without leads* (simple): the Leads page leaves the sidebar, new leads cannot be added (the lead form, import and the API refuse, with a plain message), and every enquiry becomes a deal with a contact. Switching changes nothing stored: leads already there stay, shown on the Leads page (by its address) with a banner and no "New lead" or import, and everything returns when the company switches back.
- **The web form without leads:** a known client (matched by phone or email) keeps their contact; a stranger gets a new contact (name split into first and last name, phone and email stored as the lists' primary entries). The deal is "Enquiry from <name>" in the default pipeline's first stage, linked to the contact and company, with a timeline that starts with where it came from, plus an incoming "New enquiry" activity. Repeat sales still apply: a known client gets a new deal (labelled repeat enquiry or repeat deal), or, if the company chose to add enquiries to what is open, the enquiry goes on their open deal. The assignment rules give the new deal an owner (`assignDeal`), the timeline names the rule, and the waiting enquiry goes to the owner. A company with no pipeline yet still gets a lead, so no enquiry is lost.
- A latent bug found on the way: the planned-window input in CRM settings removed the letter "D" instead of non-digits (a lost backslash); it now keeps digits only.

### CRM-37: what is built
- **Recurring deals** (migrations 055, 056; "Repeat" box on the deal page, list at /deals/recurring). A deal is made recurring every N days, weeks or months, from a start date, never ending, after N deals, or on a date. Making it recurring copies the deal's details into a template (`deal_recurring`); a runs table (`deal_recurring_runs`) records each made date. Deal lists, boards, counters and exports are untouched. The list shows each schedule's next and last deal, deals made, owner and status, and lets people edit, pause, resume or delete it.
- **Dates and "never twice":** dates are India calendar dates and a deal is made at 00:00 IST on its date. Month steps keep the day of the month and clamp at month end, always counted from the start date (31 Jan, 28 Feb, 31 Mar). `UNIQUE (template_id, run_date)` plus `INSERT … ON CONFLICT DO NOTHING` in the same transaction that creates the deal means a date is made once, even with three sweeps at once. A missed date is made on the next sweep, oldest first, at most 31 per template per sweep; pause, resume or a past start date skip dates already gone.
- **The sweep** is the SQL function `crm_run_recurring_deals(now, cap, tenants)`, run every 30 seconds by the API and taking "now" so tests move the clock. Each new deal belongs to the template's company and owner and carries a timeline line naming the schedule. A paused, finished, deleted or binned-source schedule makes nothing; restoring the source deal makes the dates missed meanwhile. An owner who has left sets `last_error` and the schedule recovers when someone active owns it.
- **Rights:** making a deal recurring needs the add and edit rights on deals and the right to change that deal; templates follow the deal read and edit levels by owner. Not done: the deals page header has no link to the list (it is reached from the Repeat box and by URL); at the "shared" level everyone sees every template.

### CRM-39: what is built
- **Quote and invoice stages** (migration 070; Settings → Quote and invoice stages; needs the "edit stages" right). Each company has one set of stages for quotes and one for invoices (`document_stages`: name, order, colour, and a kind of open, won or lost). Quotes end as Accepted or Rejected, invoices as Paid or Cancelled. They are seeded from today's statuses, so every existing document already sits in a stage. `invoices.status` is unchanged and still set by payments, sending, cancelling and converting; a trigger keeps `stage_id` in step (a status change moves the document to its stage, choosing a stage sets the status). Draft stays first; the stages the app moves documents to (accepted, rejected, paid, cancelled) can be renamed and recoloured but not removed; removing a stage in use needs a stage of the same kind to move its documents to.
- **Board and deadlines.** The Quotes & invoices screen has a List / Board / Deadlines switch. The board has one column per stage with its count and ₹ total, drag or "Move to", and "Show more" (25 cards per column). Moving follows the status rules: a paid invoice stays paid, a cancelled one keeps its number, payments are recorded rather than dragged, an invoice with payments cannot be cancelled by dragging, and a quote that has an invoice stays accepted. The deadline view groups documents still in work by due date (invoices) or valid-until date (quotes) into Overdue, Today, This week, Next week, Later and No date, in IST with weeks Monday to Sunday (read only; change the date on the document). The stage filter replaces the old status select; "Not paid" and "Overdue" remain.
- **Create from another record:** New quote or New invoice from a deal page, a deal list row, a contact, a company panel, and a contact or company list row. The document carries the client's bill-to details and GSTIN, links back to the deal, and writes "Quote Q/… created" on the deal's timeline. Deals have no product lines yet, so from a deal the document gets one line: the deal's name, quantity 1, the deal's value, GST 18%.
- Not yet built: deal product lines and "deal amount = products' total" (with products on records, phase 4), a quote expiry setting, and the stage rules on the older `PUT /invoices/:id/status`.

### CRM-41: what is built
- **Email templates** (migration 065, Settings → Email templates). A template has a name, a subject, a plain-text body with `{{merge_fields}}`, the kind of record it is for (any, lead, deal, contact, company, quote, invoice) and a scope: only me, or everyone. Personal templates are visible only to their author; shared ones need the CRM settings right to create, change or delete. Both rules are enforced by row-level security, not only in the screens. 100 personal templates per person and 100 shared per company (402 beyond).
- **Rendering:** `EmailTemplatesService.render(ctx, templateId, recordType, recordId)` reads the record under the asking person's own context, so a record or custom field they cannot see merges as nothing. Money renders as ₹1,67,880 and dates as DD MMM YYYY in IST. An empty or unknown field leaves no placeholder: spacing is tidied and a line left holding only a label like "Amount:" is dropped. Saved bodies have tags stripped; merged values are stripped of markup and escaped in the HTML copy. The service is exported for phase 7 automation.
- **Use:** when logging an email activity, the person can pick a template for that record's type; the subject and description fill in and stay editable. Nothing is sent (providers are phase 9). The settings screen has a merge-field picker (including the custom fields the person may see) and a preview against a record they pick.

### CRM-43: what is built
- **Reports** (migration 060, Analytics now has five tabs: Dashboard (unchanged), Funnels, Per person, Sales plan, Scheduled emails). Every report runs as the asking person, so their role scope decides which records count.
- **Funnels** from the same stage history the timelines show (`lead_activities`, `deal_activities`). *Classic:* for each stage, the records that were in it at some time in the period, once each, including the stage they were created in. *Conversion:* records won or lost in the period, each counted in every stage up to where it was won or lost. A record won and later lost counts as won; one lost and later won is left out. Leads have one funnel, deals one per pipeline; filters are period (IST), owner and pipeline. Open question for the product owner: the plan's wording for lost-then-won ("does not count") was read as "left out"; counting it as lost is a one-line change.
- **Per person:** new, converted and lost leads; new, won (count and ₹) and lost deals; activities created, done and overdue now.
- **Sales plan:** a target per person and month (₹ and optionally a deal count), set with the sales plan right, shown against deals won by month in IST with a percentage. People without the right see only their own line.
- **Scheduled email:** choose a report, a period, recipients, a weekday and a time in IST. A once-a-minute sweep sends each due slot once (`UNIQUE (schedule_id, slot)`), with the numbers the schedule's owner can see, up to 6 hours late and never for a slot before the schedule existed. Sending goes through a `ReportMailer` interface; until a provider is chosen the default mailer writes each message to a per-company outbox table, shown on the screen. 20 schedules per company (402 beyond). A failed send is recorded and "Send now" retries.
- Not done: open records appear only in the classic funnel. Leads that were won or lost with no move before are counted in the conversion funnel and shown as "added directly". CRM-18, the custom report builder, is untouched.

### CRM-35: what is built
- **Exceptions list** (migration 051, Settings → Exceptions). Phone numbers and emails, one per line with an optional "| comment", added in any format (98765 43210, +91 98765-43210 and 09876543210 are one number; emails ignore case). Lines that are neither a valid Indian mobile number nor an email come back with the reason and do not stop the rest; ones already listed are counted, not added twice. The list is searchable, comments can be edited in place, entries are removed one by one or in bulk, and it is paged. Changing it needs the "manage exclusions and exceptions" right (Administrators and the owner have it; any role can be given it, and it applies at once).
- **What it blocks:** `crm_exception_blocked(tenant, phone, email)` and `ExceptionsService.isBlocked()` answer for the channels that open a NEW lead or deal from a stranger, email and telephony in phase 9. Web forms and chats do not ask it, and a reply on an existing email thread is still logged, as in Bitrix24. No channel exists yet, so nothing is blocked today; the test shows a listed address and number answering "blocked" in any spelling.
- **Do not contact:** marking leads "do not contact" adds their phone numbers and emails to the list (remembering which lead did), and allowing contact again takes off only the entries that marking added, so a number someone listed by hand stays. Leads already marked were added by the migration.


### Phase 4. Quotes, invoices, products and documents (6.5 wk)

| ID | What | Pri | Wk | Done when |
|---|---|---|---|---|
| CRM-39 | **Quote and invoice stages:** configurable stages with won and lost, a board, and a deadline view. Create a quote or invoice from a deal, contact, company or list row, with client and products filled in. A deal's amount is its products' total unless it is set by hand | P0 | 1.5 | A quote made from a deal carries every product line and shows on the deal timeline |
| extends CRM-09 | **Products on records:** products on leads, as well as on deals, quotes and invoices. Quantity, discount and tax per line, with a live total. Product table columns are set per user, and an admin can apply a layout to all. A setting allows product lines that aren't saved to the catalogue. Purchase price is hidden without permission | P0 | 1 | Totals match the PDF to the paisa |
| CRM-40 | **Documents from templates:** pick a template on a deal, quote or invoice. The preview is filled from the record and company details, and can be edited before saving. Download as PDF or DOCX, print, or share a public link. Stamp and signature come from company details. The template chooses which of the company's details and bank accounts to print (a company can have more than one). Invoices get a UPI QR code. Each record lists its documents. Admins upload their own DOCX templates with merge fields. Copying the link works now; sending by email, SMS or WhatsApp waits on providers | P0 | 2.5 | The document lists every product line and the GST split, and shows on the timeline |
| CRM-41 | **Email templates** with merge fields (client name, company, deal amount in ₹), used by activities and automation | P1 | 0.5 | An empty merge field leaves no placeholder text |
| CRM-42 | **Currencies and units:** INR is the base. Other currencies have an exchange rate, and reports convert to ₹. Units of measurement can be edited | P2 | 1 | A USD deal shows in reports at its ₹ value on its won date |

### Phase 5. CRM forms, fully (2 wk)

This phase extends CRM-01 (P0). It is done when a merge-mode submission fills only empty fields and logs the whole submission on the timeline.

- **Fields:** any lead, contact, company or deal field, custom fields included.
- **Per field:** required, multiple, default value, hint.
- **Show rules:** show a field depending on an earlier answer.
- **Consent:** consent text under India's DPDP Act.
- **What the form creates:** a lead; a deal with its client; or a quote with its client.
- **Duplicates:** allow, replace, merge, or add to the client's open deal.
- **Protection:** reCAPTCHA.
- **After sending:** show a message, redirect, or reset the form.
- **Hidden fields:** values such as UTM tags.
- **Owners:** a queue that skips absent people.
- **Look:** language, a "Powered by" switch, theme and colours.
- **Waiting on providers:** callback (telephony) and Facebook lead ads.

### Phase 6. Reports (2.5 wk)

**CRM-43, P1.** Done when funnel numbers match the stage history in the timeline.

- **Classic funnel:** the stages records actually passed through.
- **Conversion funnel:** every stage up to where each record was won or lost.
  - A record moved from won to lost counts.
  - A record moved from lost to won does not.
- **Reports:** leads, deals, and activity per person.
- **Sales plan:** targets per person and month.
- **Scheduled email:** dashboards sent on a schedule, for example Monday 9:00 IST.

CRM-18, the custom report builder, stays as it is in the PRD.

### Phase 7. Automation rules and triggers (10 wk)

Runs on BullMQ, as ARCHITECTURE planned. Every job carries its tenant ID and is idempotent.

| ID | What | Pri | Wk |
|---|---|---|---|
| CRM-44 | **Rules engine and screen**, described in the list below | P1 | 4 |
| CRM-44 | **Rules that need no provider**, from the catalogue below | P1 | 3 |
| CRM-45 | **Triggers that need no provider**, from the catalogue below | P1 | 1.5 |
| CRM-44 | **Test mode** on a sample deal, with a log of every step. Deals only, as in Bitrix24. Needs the "edit CRM settings" permission | P1 | 1 |
| CRM-36 | **Tunnels:** when a deal reaches a stage, copy or move it to a stage in another pipeline. A tunnel is a rule, with the same timing and conditions | P1 | 0.5 |

**What the rules engine and screen cover:**
- **Where rules go:** on each stage of leads, each deal pipeline, quotes and invoices.
- **When a rule runs:**
  - immediately;
  - after a delay of at least 10 minutes;
  - before or after a date ("a day before the event at 10:00");
  - at an exact time.
- **Timing details:**
  - Each run can be kept to company working hours. A run that would fall on a day off moves to the nearest working day.
  - It can also wait for the owner's working day (needs working-hours and leave data).
  - If a record reaches a stage after a rule's time has passed, the rule runs at once.
- **Order:** a rule runs after the rule above it, or alongside it.
- **Conditions:**
  - operators: empty, not empty, equals, not equals, is one of, is none of, contains, does not contain, greater than, less than, at least, at most, between;
  - combined with AND and OR, with AND checked first;
  - a time-of-day range must sit within one day, so add two ranges to cross midnight.
- **Rule management:**
  - disable, copy and delete;
  - move or copy rules between stages and pipelines: one stage at a time, select all, undo, and not while changes are unsaved;
  - stop the remaining rules on one record.
- **Stage and pipeline changes:** when a "Change stage" or "Change pipeline" rule moves a record, its remaining rules stop.
- **On each record:** an Automation tab shows each rule as done, failed (with the reason), waiting, or not run.
- **Who:** values can come from fields on the record, other records, constants and earlier rules' results. Changes are made as a chosen person ("change on behalf of"), and the record's history shows that person.
- **Waiting rules:** "Wait for lead stage" and "Wait for deal stage" keep one waiting run per record. Bitrix24 warns that in a run started on every change, each change starts another waiting copy and they all fire together; we refuse a second copy instead.

**Done when:**
- A rule set for 1 day before the close date fires once, at the right IST time.
- A failure shows its reason on the record.
- Each rule and trigger has a test that runs it on a real record under RLS.

**Rule catalogue.** These are Bitrix24's names, grouped as Bitrix24 groups them.

| Group | Needs no provider (build now) | Waits on a provider |
|---|---|---|
| Customer communication | – | Send email to customer (click tracking; uses the contact before the company) · Send SMS to customer (200 characters) · Send WhatsApp message (template) · Send a message to Open Channel · Make a call (spoken text or audio) · Invite customer to messenger |
| Employee alerts | Add notification · Add comment to item · Add post (feed) · Create group chat · Add members to group chat · Send message to group chat · Send message to direct chat | Send email (to an employee) · Send SMS to employee |
| Repeat sales | Create repeat lead (needs a client; usually delayed, e.g. 6 months; lead name and owner) · Copy deal (name, default "<title> (Copy)"; target pipeline; first stage; owner; option to copy the timeline) · Plan activity (all CRM-31 fields; complete automatically on stage change). Bitrix24's separate "Schedule a call" and "Schedule a meeting" are Plan activity with the type preset to call or meeting, and also go on the owner's calendar | – |
| Manage items | Modify item (append or replace multi-value fields) · Change observers (add, remove, replace) · Change responsible person (random, first available, in order; skip absent people; skip people who are off work). **If everyone is skipped, the owner stays and an admin is told**, rather than failing silently · Change stage · Change pipeline (deals only) · Delete item (goes to the recycle bin) · Create CRM item · Create using source (convert a lead, with the deal pipeline to use and "don't close the lead's activities after conversion"; a quote or invoice from a deal) · Add CRM event (a timeline entry of type information, phone call or email sent, with text and author) · Create contact for lead · End tasks created in chosen stages · Create task | – |
| Customer information | Modify contact · Modify company (first linked one) · Add customer to exceptions (**keeps the record**, decision 3) · Modify details · Get details values | – |
| Products (deals, quotes, invoices) | Add a product item (one per rule) · Copy or move product items · Get product item information · Delete product items | – |
| Paperwork | Create document (wait for the PDF; stamp and signature; public link) | Submit document for signing (e-signature) |
| Flow and data | Pause (a set time) · Wait for lead stage · Wait for deal stage (one or more stages, or any final stage) · Get CRM data · Get CRM item information (first match of a filter) | Pause until the customer replies (needs an incoming channel) |
| Payments | – | Create payment link (Razorpay) · Process automatic payment · Get payment information |
| Ads | – | Add customer to Facebook audience · Add customer to Google Ads audience |
| Custom record types (CRM-47) | Create SPA · Edit SPA item · Get SPA item information · Delete SPA | – |

**Trigger catalogue.** All 19 Bitrix24 triggers.
- **Every trigger's settings:** a condition, a name, who the stage change is made as (default: the owner), and whether it may move a record back to an earlier stage.
- **Example to test against** (izaaptech guide): a new lead gets an email on day 0 and a call task on day 1. If nothing has happened, it gets a second email on day 3, and it moves to "Nurture" on day 7.

| Group | Needs no provider (build now) | Waits on a provider |
|---|---|---|
| Manage items | Track field value change · Track responsible person change | – |
| Paperwork | Track new entity (document created from a chosen template) · Track entity view (client opened a document link) | Watch for signing by sender · by recipient · by all parties |
| Communication | Track feedback form submit (and any CRM form) · Track customer's initial message · Track chat accepted event · Track chat accepted time (seconds) · Track customer messages (exact phrase). The four chat triggers run on our own website chat (CRM-14) | Track email message view · Track link clicks · Track incoming email · Track email message to customer · Track outbound call · Track inbound call · Track missed call |
| Payments (our addition) | Invoice paid: Bitrix24's overview names it, and we already record payments | – |

### CRM-44, CRM-45, CRM-36: what is built (migration 090)
Company → Automation has a board per record type (leads, each deal pipeline, quotes, invoices) with a column per stage holding its triggers and rules. Rules are added from the catalogue above and set up in a side panel: timing (immediately, after at least 10 minutes, before or after a date, at an exact time, within working hours or the owner's working day), AND/OR conditions, values from the record, its people and earlier rules, and "change on behalf of". Rules can be reordered, run alongside each other, disabled, copied, deleted, and moved or copied between stages and pipelines with undo. Each lead, deal, quote and invoice shows its rules as done, failed with the reason, waiting with when, or not run, and the rest can be stopped. Deals have a test mode that writes nothing. Company working hours and days off are set on the Working hours tab. Jobs run from a Postgres queue (no Redis), each once, as a named person under row-level security. Rules and triggers that need email, SMS, WhatsApp, calls, e-signature, payments or ads are listed as "Needs a provider" and cannot be added; custom-record-type rules wait for CRM-47 (now built; not yet wired together); the website chat triggers fire when the chat (CRM-14) reports its events. Record events come from database triggers, so imports, bulk actions and every other write path are seen.

**Variables and constants (migration 190).** The Variables and Constants tabs keep up to 200 named values for the whole company: text, number, whole number, amount, date, date and time, person, or yes/no, one or several, usable everywhere, in the CRM, or on one kind of record. They go into rule settings, conditions and workflows through "Insert value". Type, "several" and where it can be used stay as they were made, and one in use cannot be deleted. The rules "Edit variable" and "Math operations" (+ − × ÷) change a variable; two running at once both count, and dividing by zero fails with the reason. A constant is changed only by hand, which the database checks too. Changing one needs the automation right for every kind of record it can be used on. Conditions can also compare with another field, and check the time of day of a date and time field.

**Tunnels, test logs, restart (migration 191).** "Pipelines and tunnels" shows every pipeline with its stages and the tunnels between them; a tunnel is made, changed or deleted there or on the rules board, which show the same rule. A copy can get its own name and owner. Each test run is kept under Test logs (the latest 200) with its steps and errors, and can be renamed; someone who cannot see the deal does not see its steps. Several rules can be added at once from the catalogue, and those not set up yet are marked. Rules can be copied or moved to another kind of record, with undo; those that would not work there stay and are named with the reason. "Restart automation rules" (`POST /automation/restart`, `components/crm/RestartRules.tsx`) runs the current stage's rules again on chosen records. Not built: test mode on a real deal, which waits for a customer to write through a Contact Center channel.

A rule is never set off again by its own doing in one go: a deal copied into the same stage is not copied again, and the copy's history says so (migration 125). After a wait of a minute or more, or once a person moves the record, the rule runs again, so "copy this deal after a month" goes on month after month.

### Phase 8. Workflows and custom record types (10 wk)

| ID | What | Pri | Wk | Done when |
|---|---|---|---|---|
| CRM-46 | **Workflow designer** for leads, deals, contacts, companies, quotes and invoices. **Starts** on create, on change, or by hand. **Kinds:** sequential first, then state-based, the same order as Bitrix24. **Blocks:** condition, task, approval (one person, or several in turn), notification, set field, set variable, wait, loop over records, and every phase 7 rule. **Values:** constants (e.g. "Accountant"), variables, and record values such as `{deal title}` or `now + 2 days`. **Runs:** a list with each run's status and the step it is waiting on. Templates import and export as files | P2 | 6 | The intervolgaru example works: when a deal is won, the closer gets "Prepare documents" due in 2 days, with Accounts as observer |
| CRM-47 | **Custom record types ("smart processes"):** a company defines its own record type (for example contracts or service requests) with stages, custom fields, a form layout, permissions, automation, products and links to deals and contacts. A deal shows a tab of its linked records | P2 | 4 | A new record type gets a list, board, form and automation with no code change |

These are P2 because phase 7 rules cover most of what sales teams use. Approvals here can also serve CRM-19, discount approval.

### CRM-47: what is built (custom record types; migrations 110–112)
Under Settings → Record types a company creates its own type, such as contracts or service requests, with an icon, colour, stages marked open, won or lost, optional products, and links to contacts, companies, deals and other types. Each type gets a list with filters, saved views, inline edit, bulk actions and export, a board by stage, and an item page with a form layout, custom fields, timeline, activities, products and links, with no code change. Access is set per type and role (none, own, own and shared, all) and enforced by row-level security. Linked items show on deals, contacts and companies, and deleted items go to the recycle bin. Rules and triggers run on items too (migration 113), with Create, Edit, Get and Delete item rules on leads, deals, quotes and invoices. "Modify item" changes custom fields too, and rules can use them in conditions, messages and timing. Items import from a CSV file saved from Excel, up to 5,000 rows, and each row that could not be added is listed with its reason.

### CRM-46: what is built (workflow designer; migrations 120, 124 and 125)
Automation → Workflows holds workflows for leads, deals, contacts, companies, quotes and invoices, run by the same job worker as the rules. A workflow starts on create, on a change with conditions, or by hand. Blocks: condition, set variable, set field, notification, task with observers, approval (any, all, or in turn), wait, loop over records, and run an automation rule. A run keeps the steps it started with, so editing a workflow never changes a run under way. Workflows export and import as files (imported disabled). Custom fields work in conditions, messages, timing and field changes. A workflow that is turned on must have every block filled in; an unfinished one can be saved turned off.

A workflow runs once at a time on a record. It is not started again by its own changes, nor by a record it added, unless it waited or asked someone first. A loop goes through up to 100 records, and says how many it did, which could not be done and why, and whether more matched.

A workflow is either step by step or by states, chosen when it is built. In a state-based one, a record starts in the first state, whose blocks run on entering it, and waits there until something moves it: a button on the record (for anyone who can edit it, or only for named people), a "Go to a state" block, an unmet condition, a rejected approval, or a time limit. Leaving a state drops what it was waiting for. It ends in a final state, and is stopped with the reason after 100 moves, so a circle cannot run for ever. Limits: 30 states, 10 buttons in each.

Inside a loop the designer builds a task, a notification or a field change.

### Phase 9. Channels (after provider decisions)

These requirements are already in the PRD:
- CRM-13: inbox for WhatsApp and email.
- CRM-14: website chat, Instagram and Facebook.
- CRM-15: telephony.
- CRM-16: marketing.

When a provider is chosen, its channel gets:
- timeline entries as incoming activities (CRM-31) that count in the incoming counter (CRM-32);
- new leads, checked against the exceptions list (CRM-35);
- the "waits on a provider" rules and triggers from phase 7.

Sizing comes once the providers are known.

### CRM-42, CRM-13, CRM-14, CRM-15: what is built (migrations 100–103)
**Currencies (CRM-42):** Settings → Currencies holds the company's currencies and their dated exchange rates against ₹ (rates are history, so a deal won on 10 Mar is counted at the rate that applied then, even after the rate changes); Settings → Units holds an editable unit-of-measure catalogue. Deals and leads carry a currency; changing it converts the stored amount at today's rate, and is refused while the record has product lines. A catalogue product added to a non-₹ deal is priced in that currency at today's rate. Quotes and invoices always stay in ₹ (GST invoices). `crm_to_inr(amount, currency, date)` is the one conversion every report uses.

**Channels (CRM-13, CRM-14, CRM-15):** a channel framework behind provider interfaces, so a real WhatsApp, email, SMS or telephony provider can be plugged in without changing the rest of the app. A shared inbox lists conversations across channels with assign, close and reopen; a website chat widget (embeddable, `public/chat-embed.js`) serves visitors with no sign-in, reporting its initial-message, message and chat-accepted events for CRM-44's chat triggers; a telephony call log records inbound, outbound and missed calls against a lead or deal. Channel events (`customer.initial_message`, `customer.message`, `email.incoming`, `chat.accepted`, `message.outgoing`, `call.inbound`, `call.missed`, `call.outbound`) are emitted after each write commits, which fire the matching automation triggers. Chat uses polling, not a socket, and rate limits are per-process; CRM-16 (marketing) and real providers are not built.

## Not planned (say if you want any)

| Bitrix24 feature | Why |
|---|---|
| CoPilot: call transcripts, fields filled from a call, speech analytics, sales scripts, AI repeat sales | Not in the PRD, and needs telephony first |
| Booking resources and meeting rooms, "Book a resource" and "Cancel booking" rules | Not a CRM item in our product |
| Online store orders | Not in the PRD |
| Migration apps from other CRMs, the Market catalogue | Import covers migration; apps are ADM-14 |
| Industry presets ("import a solution") | Can come after launch |
| Mobile CRM | Covered by the MOB requirements |
| Real-deal test mode (waits for Contact Center to create a deal) | The sample-deal test mode covers it |

## Totals

| Phase | Weeks |
|---|---|
| 0 Paperwork | 0.5 |
| 1 Record foundations | 8 |
| 2 Roles and permissions | 4 |
| 3 Lead and deal work | 14 |
| 4 Quotes, invoices, products, documents | 6.5 |
| 5 CRM forms | 2 |
| 6 Reports | 2.5 |
| 7 Automation rules and triggers | 10 |
| **0 to 7** | **47.5 (about 11 months for one developer, about 6 with two)** |
| 8 Workflows and custom record types | 10 |
| 9 Channels | after provider decisions |

These are estimates. After each phase, update the ROADMAP status and `docs/CRM-COVERAGE.md`.
