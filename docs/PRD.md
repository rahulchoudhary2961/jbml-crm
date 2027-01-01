# [Your Brand] Business Suite — Product Requirements Document

Dec 3, 2026 · Jugajyoti Patra · Draft 0.1 for review

> Transcribed from the PDF "[Your Brand] Business Suite — Product Requirements Document" (35 pages).
> Figma file: `8Eh25c7qgCEzpzLVBHIzGL` ("[Your Brand] — Business suite UI"), 49 screens in 8 sections.
> Priorities: **P0** must ship at launch · **P1** ships within 6 months after launch · **P2** comes later.

## Overview

[Your Brand] is one workspace where an Indian company of 5 to 250 people runs its team, customers and work: chat, CRM, tasks, HR and automation, sold as a rupee subscription. This document defines what the product must do at launch and after, who it serves, and how we will know it works.

**Problem.** Most small and mid-size Indian companies run on WhatsApp groups, Excel sheets and Tally. Customer history, tasks and approvals sit in different places, so the owner cannot see the business in one view. Tools built for other markets treat GST invoices, UPI payments and WhatsApp selling as extras.

**Promise.** Bitrix24-level breadth with a simpler, faster interface in the Frappe UI style. GST invoices, UPI autopay, WhatsApp and Tally sync work out of the box. Local partners sell, set up and support the product.

**Goals for the first 12 months after launch** (proposed targets; replace them with your business plan):

| Goal | Measure | Target |
|---|---|---|
| Paying customers | Companies on a paid plan | 300 |
| Activation | New workspaces with 5 or more active users in week 1 | 40% |
| Retention | Paying companies lost per month | Under 2% |
| Revenue | Monthly recurring revenue (MRR) | ₹25 lakh |
| Reliability | Monthly uptime of the workspace app | 99.9% |

**Not in scope for the first year:**
- Full accounting, payroll and statutory filing. We sync with Tally instead.
- Manufacturing, production planning or full warehouse management.
- On-premise or self-hosted editions.
- Code changes for single customers. Customers extend the product through custom fields, automation and the API.

**Status.** Draft 0.1 for review, based on the 49 screens in the Figma file.

## Target users and personas

We sell to owner-run Indian companies with 5 to 250 employees, starting with trading, textiles and B2B distribution (proposed first market). The buyer is the owner or office manager, who often buys through a local IT partner. Most staff work on Android phones, in English plus Hindi or a regional language.

**Customer side** (the sample company in the designs is Sharma Textiles, Surat):

| Persona | Role | What they need | Main screens |
|---|---|---|---|
| Priya | Owner and admin | See the business at a glance, control who sees what, pay the bill | Feed, Analytics, Admin control panel |
| Rahul | Sales manager | Pipeline by stage, team targets, approve big discounts | Deals, Analytics, Approvals |
| Imran | Sales rep, often in the field | Capture leads from WhatsApp and IndiaMART, send quotes fast, follow up on time | Leads, Deal page, Mobile app |
| Neha | Accountant | GST quotes and invoices, payment status, Tally sync | Invoices, Catalog |
| Ananya | HR manager | Employee records, attendance, leave approvals | People, Time tracking, Approvals |
| Kavita | Support agent | Answer WhatsApp, phone and website chats from one inbox | Contact center, Messenger |
| Deepak | Supervisor or employee | Daily tasks, check-in, team chat, mostly on a phone | Mobile app, Tasks |

**Platform side and partners:**

| Persona | Role | What they need | Main screens |
|---|---|---|---|
| You | Platform owner | Revenue, customers, plans and risk in one view | Super-admin overview, Tenants, Billing |
| Support staff | Your helpdesk team | Fix customer problems without seeing more than needed | Support access and audit |
| Billing staff | Your finance team | Failed payments, refunds, GST invoices | Billing and revenue |
| Engineer | Your tech team | Server health, backups, safe releases | Servers and jobs, Releases and flags |
| Partner | Reseller, for example Vyapar Tech | Sell, set up and support their clients with limited admin rights | Partners, client workspaces |

## Product surfaces and navigation

The product has three web surfaces and a mobile app, and each sees a different slice of the same platform.

- **Super-admin panel** — for you and your staff, across all companies: tenants, plans, billing, partners, servers, releases, support access, audit. Manages every company.
- **Partners** — resellers such as Vyapar Tech: sell, set up and support; limited admin rights, no seat.
- **Each customer company (tenant), with its data kept apart:**
  - **Workspace app** — every employee, in the browser: feed, chat, CRM, tasks, HR, drive, calendar, AI assistant.
  - **Admin control panel** — customer admins only: users, roles, departments, security, data, billing.
  - **Mobile app** — employees on Android and iOS: today, chat, deals, approvals, check-in.

**How people move around:**
- **Workspace app**, at `company.[your-domain]`: a left sidebar grouped by Collaboration, CRM, Tasks, HR and Sites; a top bar with search (Ctrl K), the work-day timer, Ask AI, notifications and the profile.
- **Admin control panel:** opened from Settings by admins only. It swaps the sidebar for its own and keeps a "Back to workspace" link at the top.
- **Super-admin panel**, on a separate address such as `admin.[your-domain]`: only staff accounts can sign in, from the office or VPN.
- **Mobile app:** bottom tabs for Today, Chat, CRM and More, with deep links from notifications to the exact record.

## Scope and release plan

Four phases and three gates; the team moves to the next phase only when a gate's criteria are met. Proposed plan in months from the start of build; set real dates once team size is known.

| Phase | When | Contents |
|---|---|---|
| Build MVP | Months 1–5 | All P0 items; web, admin, mobile; security test |
| Private beta | Month 6 | 15 companies via 2 or 3 partners; free, weekly reviews |
| Launch and v1 | Months 7–12 | Paid plans live; all P1 items; Hindi, AI, API |
| v2 | Months 13–18 | P2 items: sites, store, apps, inventory, workflows |

| Gate | Criteria |
|---|---|
| Beta ready | P0 acceptance met; security test passed |
| Launch | 10 firms active weekly; no critical bugs open; 99.9% uptime for 30 days |
| Scale up | 300 paying companies; churn under 2% |

The launch gate matters most: paid plans go live only after beta companies use the product every week and the platform has held 99.9% uptime for a month. The Priority column in each table is the live scope list.

> **Changed 3 Dec 2026:** the launch now ships a smaller set of P0 items (CRM, tasks, basic chat, admin and billing). The exact list is in [ARCHITECTURE.md](ARCHITECTURE.md#launch-scope).

## Functional requirements: Collaboration

Collaboration replaces WhatsApp groups and shared folders for internal work. At launch it covers the feed, chat, calendar, drive, notifications and search; meetings, workgroups and the knowledge base follow.

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| COL-01 | Feed: post announcements, polls and thanks to the whole company, a department or a group, with comments, reactions and @mentions | P0 | A post is visible only to the audience chosen. A mentioned person gets a notification within 5 seconds. |
| COL-02 | Important posts: mark a post as important and see who has read it | P1 | The author sees a live count such as "Read by 14 of 18" and the names behind it. |
| COL-03 | Messenger: one-to-one and group chats with threads, files, voice notes, read receipts and search | P0 | 95% of messages reach an online recipient within 1 second. Messages sent while offline arrive when the device reconnects. |
| COL-04 | Chat about a record: start a chat from a deal, task or invoice, linked back to it | P1 | The record page shows the linked chat, and the chat header links to the record. |
| COL-05 | Video meetings in the browser with screen sharing, recording and notes | P1 | Guests join from a link without installing anything. Recordings land in Drive within 10 minutes. |
| COL-06 | Calendar: personal and shared calendars, invitations, meeting rooms and free/busy view | P0 | Invitees get the invite in the app and by email. Double-booking a room is blocked. |
| COL-07 | Two-way calendar sync with Google and Microsoft | P1 | A change on either side appears on the other within 5 minutes. |
| COL-08 | Drive: personal, department and company folders with versions, previews and share links that expire | P0 | PDF, Office files and images preview without download. Usage counts against the plan's storage limit. |
| COL-09 | Edit documents and spreadsheets together in the browser | P2 | Two people can edit one file at once and see each other's cursor. |
| COL-10 | Workgroups: spaces for a team, project or client with their own feed, chat, files and tasks | P1 | External guests can join a workgroup without using a paid seat and see nothing outside it. |
| COL-11 | Knowledge base: pages with headings, images, version history and permissions | P1 | Search finds page text, and restricted pages never appear in results for people without access. |
| COL-12 | Notifications in the app, as phone push and as an email digest, with per-person settings | P0 | Each person can mute a chat, a workgroup or a type of alert. |
| COL-13 | Global search (Ctrl K) across people, deals, tasks, files and messages | P0 | Results respect permissions and the first results show within 300 milliseconds for a 250-person company. |

Open question: which open-source office editor to embed for COL-09, and does its licence allow resale?

## Functional requirements: CRM and sales

CRM is the main reason companies pay, so its core ships at launch: leads, deal pipelines, contacts, GST quotes and invoices, and a WhatsApp and email inbox. Telephony, campaigns and custom reports follow within 6 months.

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| CRM-01 | Leads come in from web forms, WhatsApp, email, Excel import and manual entry, with duplicate checks | P0 | Duplicates are matched on phone (normalised to +91), email and GSTIN. Importing 5,000 rows takes under 1 minute. |
| CRM-02 | Leads arrive automatically from IndiaMART and similar marketplaces | P1 | A new marketplace enquiry becomes a lead within 5 minutes, tagged with its source. |
| CRM-03 | Lead and deal lists with filters, sorting, saved views, bulk actions and a board view by stage. The server filters, sorts and pages, so lists stay correct at any size | P0 | Saved views keep their filters, columns and sort per person. Tab and chip counts equal what the list shows when clicked. Bulk-assigning 500 records finishes in under 10 seconds. "Select all N matching" applies an action to every lead that matches the filters, including those on other pages. Clicking a column heading sorts by it. A list with more than 1,000 leads shows correct totals and counts. |
| CRM-04 | Assignment rules: round-robin, by territory or by source | P0 | Each new lead gets an owner within 1 minute, and the rule that assigned it is shown on the lead. |
| CRM-05 | Convert a lead into a contact, a company and a deal in one step | P0 | No data is lost on conversion, and the lead's history (stage changes, owner changes, notes, merges) is copied to the deal's timeline. Open to-dos move to the deal. |
| CRM-06 | Several deal pipelines with custom stages, win probability, expected close date and required fields per stage | P0 | A deal cannot move to a stage until that stage's required fields are filled. Every move is logged. |
| CRM-07 | Deal page with one timeline of calls, emails, WhatsApp messages, notes, tasks and quotes | P0 | Every activity on the deal appears on its timeline within 5 seconds, newest first. |
| CRM-08 | Contacts and companies with GSTIN, PAN, billing and shipping addresses and several contacts per company | P0 | GSTIN is checked for format (15 characters) and the state is filled in from its first two digits. |
| CRM-09 | Product and service list with HSN or SAC code, unit, price and GST rate | P0 | Adding an item to a quote fills its tax rate and code. |
| CRM-10 | Price lists, variants and simple stock quantities | P1 | A quote uses the customer's price list when one is set. |
| CRM-11 | GST quotes and invoices: CGST and SGST within a state, IGST across states, PDF, sharing by WhatsApp or email, and a payment link | P0 | Tax splits follow the place of supply. Invoice numbers are consecutive and unique per financial year, at most 16 characters. |
| CRM-12 | E-invoice (IRN and QR code) and e-way bill through a GST service provider, for customers who must issue them | P1 | The IRN and QR code print on the invoice PDF, and a failed upload shows the portal's reason. |
| CRM-13 | Contact center inbox for WhatsApp Business and email, with assignment, reply templates and response timers | P0 | A message from an unknown number creates a lead. The inbox shows how long each chat has waited. |
| CRM-14 | Website chat widget plus Instagram and Facebook messages in the same inbox | P1 | A chat started on the website continues on WhatsApp without losing history. |
| CRM-15 | Telephony: click to call, call recording and call logs through a cloud phone provider | P1 | Each call is logged on the right contact with its recording and duration. |
| CRM-16 | Marketing: customer segments, email and WhatsApp template campaigns, opt-outs and results | P1 | People who opted out never receive a campaign. Results show sent, delivered, read and replied. |
| CRM-17 | Standard sales dashboard: pipeline value by stage, win rate, revenue by rep and by month | P0 | The numbers match a list view with the same filters. |
| CRM-18 | Custom report builder with export to Excel | P1 | Exports respect the person's Export permission. |
| CRM-19 | Discount approval: discounts above a set limit go to the department head before the quote is sent | P1 | A quote over the limit cannot be sent until approved, and the approval is logged on the deal. |
| CRM-20 | Lead timeline: every stage change, owner change, edit, note, merge and conversion is kept on the lead, newest first, with who did it and when (IST) | P0 | Moving a lead's stage by the stage bar, the board, the panel or a bulk action adds one entry each. Edits list the field names, not their values. A person in another company never sees an entry. |
| CRM-21 | To-do chips on the lead list: overdue, due today, planned and no to-do, counted from the open tasks linked to each lead | P0 | A chip's number equals the rows the list shows when it is clicked, with the other filters kept. Done tasks never count. Leads that are converted or marked not a fit are left out of the chips. |
| CRM-22 | Merge duplicate leads: keep one lead, fill its empty fields from the others, and move their to-dos and history to it | P0 | Nothing is lost: notes from every lead are kept, the most advanced stage wins, and a converted lead cannot be merged. The merge is one entry on the kept lead's timeline. |
| CRM-23 | The lead list stays current: a banner announces leads added by others, and other open tabs refresh after a change | P1 | A new lead appears as "N new leads" within 30 seconds; rows never move on their own. Instant push waits for the real-time gateway (COL-03). |
| CRM-24 | Configurable lead stages: each company names its own, marks each as in work or lost, and chooses fields a lead must have before it enters a stage. A lost stage asks for a reason | P0 | "New" is always first and "Converted" last and neither can be removed. A lead cannot enter a stage until its required fields are filled; moving many leads skips and names those that lack them. A stage that holds leads cannot be removed until they are moved. The lost reason shows on the lead and its timeline. Counts, tabs, chips and the dashboard follow the company's stages. |
| CRM-25 | Observers on a lead, and group actions on selected leads: convert many, merge selected, create a task for each, add observers | P0 | Observers are told when the lead changes stage. Converting many leaves alone, and names, any lead that may already be in the CRM or lacks what the first deal stage needs; the rest convert. Converting can create any combination of contact, company and deal, and at least one is required. |
| CRM-26 | "Do not contact" flag on leads, set one by one or in bulk, with a filter and a badge | P0 | A flagged lead is marked on the list and its panel and can be filtered in or out. Campaigns and call lists (CRM-15, CRM-16) must leave flagged leads out. |
| CRM-27 | Dropdown lists in settings: sources, contact types, company types, industries, company size, deal types, salutations and call results; every stage has an editable colour | P0 | Default sources can be renamed but not deleted. A renamed value shows its new name everywhere, including on old records. |
| CRM-28 | Full person fields on leads and contacts: salutation, first and last name, several phone numbers and emails each with a type (the first is primary), address (leads), source description and "visible to everyone"; the new-lead form has a client picker for an existing contact or company | P0 | Duplicate checks match any of a record’s phone numbers or emails. Picking a client links the lead to that contact or company, fills only the details the form left empty, and converting offers that client first. A contact or company from another company cannot be linked. A lead, contact or import row is a duplicate if any of its phone numbers or emails matches any of another record’s. "Visible to everyone" is stored now and takes effect with roles (ADM-05). |
| CRM-29 | Recycle bin for leads, deals, contacts, companies, quotes and invoices | P1 | A deleted record can be restored for 30 days with its timeline, products and links intact, then it is purged. |
| CRM-30 | Repeat leads and deals: a lead linked to a known contact or company is a repeat lead; a deal is a repeat enquiry (no won deal yet) or a repeat deal (has one); filters for both; a setting to add new enquiries to the existing record instead | P0 | A second enquiry from a known phone number creates a repeat lead linked to that contact, even if the old lead was closed as lost. A repeat lead converts only into a deal. |
| CRM-31 | Activities on any record: calls, meetings, to-dos and logged emails with deadline, reminders, colour, people involved, address and video link; incoming items (missed call, email, chat, payment) stay open until done | P0 | A reminder reaches the owner at its time (IST), and every activity shows on the record’s timeline. An activity can complete itself when the stage changes. |
| CRM-32 | Counters and focus: incoming and planned counters per person, visible to managers for their people; records with new incoming items or comments move to the top | P0 | Each counter equals the records its filter shows. Planned counts overdue items and items due within 15 minutes (a setting). |
| CRM-33 | Activities view (records grouped by next activity: overdue, today, this week, next week, later, none) and Calendar view for leads and deals | P1 | Moving a card in the Activities view changes the activity’s deadline. |
| CRM-34 | The same list features on every record: inline edit, server-side list, sort, timeline, bulk actions and saved views for deals, contacts, companies, quotes and invoices; a Dependencies tab on contacts and companies | P0 | Each list stays correct past 10,000 records, and its counts match the rows. |
| CRM-35 | Exceptions list of phone numbers and emails that never create a lead or deal automatically from email or calls | P1 | An email from a listed address creates no lead; replies to existing threads are still logged; web forms and chats are not blocked. Records are flagged, never deleted. |
| CRM-36 | Copy a pipeline with its stages, permissions and layout; tunnels that copy or move a deal to another pipeline when it reaches a stage | P1 | The default pipeline and any pipeline holding deals (including in the recycle bin) cannot be deleted. A tunnelled copy keeps the client, products and a link to the original deal. |
| CRM-37 | Recurring deals from a template on a schedule | P1 | The deal for each run appears on its date (IST), and a missed run is never created twice. |
| CRM-38 | CRM mode: with leads, or without leads (every enquiry becomes a deal with a contact or company) | P2 | Switching keeps all data. In “without leads” mode a web form creates a deal and no lead. |
| CRM-39 | Quote and invoice stages with won and lost, board and deadline views; create a quote or invoice from a deal, contact, company or list row | P0 | A quote made from a deal carries every product line and shows on the deal timeline. |
| CRM-40 | Documents from templates on deals, quotes and invoices: preview, edit, PDF or DOCX, print, public link, stamp and signature, UPI QR code, and company-uploaded DOCX templates | P0 | The document lists every product line and the GST split, and appears on the record’s timeline. |
| CRM-41 | Email templates with merge fields, used by activities and automation | P1 | An empty merge field leaves no placeholder text. |
| CRM-42 | Other currencies with exchange rates (INR base) and editable units of measurement | P2 | Reports show a foreign-currency deal at its ₹ value on its won date. |
| CRM-43 | Funnel reports (classic and conversion), lead, deal and activity reports, sales plan targets and dashboards emailed on a schedule | P1 | Funnel numbers match the stage history. A record moved from won to lost counts; one moved from lost to won does not. |
| CRM-44 | Automation rules on each stage of leads, deal pipelines, quotes and invoices: run immediately, after a delay, before or after a date, or at an exact time, with working-hours options, conditions (AND, OR) and order; a test mode on a sample deal | P1 | A rule set 1 day before the close date fires once at the right IST time. Each record shows every rule as done, failed (with reason), waiting or not run. A rule that moves the stage stops the rest. |
| CRM-45 | Triggers that move a record to a stage when something happens: field changed, owner changed, document created or viewed, form submitted, chat events, invoice paid, and email, call and signing events once providers exist | P1 | An invoice paid in full moves to its trigger’s stage within 1 minute. A trigger moves a record backwards only when set to. |
| CRM-46 | Workflow designer for CRM records: sequential and state-based, with conditions, tasks, approvals, variables, waits and loops | P2 | A won deal gives its owner a “Prepare documents” task due in 2 days with Accounts as observer, built without code. |
| CRM-47 | Custom record types (smart processes) with their own stages, fields, layout, permissions, automation and links to deals and contacts | P2 | A new record type gets a list, board, form and automation with no code change. |

## Functional requirements: Tasks and projects

Tasks are what employees open every day, so tasks, projects and the board view ship at launch. Gantt, scrum and time tracking follow for teams that run longer projects.

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| TSK-01 | Create a task with title, description, owner, helpers, watchers, due date, priority, checklist, files and links to records | P0 | The owner is notified at once. A task turns overdue the minute its due time passes. |
| TSK-02 | My tasks: list, board and calendar views with filters such as due today, overdue and assigned by me | P0 | Counts on each filter match the list behind it. |
| TSK-03 | Projects that group tasks, with members, stages and their own permissions | P0 | People outside a private project cannot find its tasks in search. |
| TSK-04 | Board view with custom columns and drag and drop | P0 | Moving a card changes the task's status and logs who moved it. |
| TSK-05 | Task page with a chat beside it (messages, files, @mentions, changes), subtasks and a full history of changes | P0 | Every field change shows who made it and when. |
| TSK-06 | Create a task from a chat message, feed post or email | P0 | The new task links back to the message it came from. |
| TSK-07 | Recurring tasks and task templates, each open only to those given access | P1 | A recurring task creates its next copy when the current one is closed or on schedule. |
| TSK-08 | Reminders before the due time and escalation of overdue tasks to the department head | P1 | Escalation follows the department structure from the admin control panel. |
| TSK-09 | Dependencies and a Gantt chart | P1 | Moving a task in the chart moves the tasks that depend on it. |
| TSK-10 | Scrum: backlog, sprints, story points and a burndown chart | P1 | Closing a sprint moves unfinished items to the backlog or the next sprint, as chosen. |
| TSK-11 | Time spent on tasks: start and stop timer or manual entry, with reports by person and project | P1 | Time totals in reports match the sum of entries on the tasks. |
| TSK-12 | On-time completion report per person and department | P2 | Shows tasks closed on time as a share of tasks due in the period. |
| TSK-13 | Control of a task: approval on completion, required status summary, rules for changing the deadline, skip weekends, closing together with subtasks | P0 | A task with approval that the assignee completes, from any screen, waits in review until the creator accepts it or sends it back. |
| TSK-14 | Rights on tasks by part in the task, role, department and project: an employee sees the tasks they take part in, a department head those of their people, and roles change both; deleted tasks go to the recycle bin for 30 days | P0 | A person without the right gets a plain refusal, and a restored task has its comments and history. |
| TSK-15 | Several checklists on a task, with sub-items, important items, order and copy | P1 | A copied checklist has the same items, all open. |
| TSK-16 | Task list filters, saved views, group actions, favourites, mute, unread comments, export and import | P1 | Counts match the list, and a group action names what it could not change. |
| TSK-17 | Custom fields on tasks | P1 | A required field stops a save until it is filled in. |
| TSK-18 | Project page: goal, dates, tags, owner, moderators, join and leave, permissions, archive, chats, feed, calendar with meetings, files, and guests from outside (COL-10) | P1 | Only the owner changes permissions, and people who are not members cannot find a private project. |
| TSK-19 | Task efficiency per person: share of tasks not overdue in a period | P2 | The number opens the tasks behind it. |
| TSK-20 | Flows: a queue of similar tasks given to a team in turn, by a manager or taken by members | P2 | Two tasks sent at once go to two different people in the queue. |
| TSK-21 | Rules and triggers on the stages of a project, on task statuses and on a person's own planner | P2 | A card entering the stage runs each rule once. |

## Functional requirements: HR and automation

At launch HR covers the employee directory and clock-in, because the top bar's work-day timer depends on them. Leave, approvals and automation rules follow; payroll stays out of scope and is exported instead.

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| HR-01 | Employee directory with photo, department, manager, phone and skills | P0 | Searching a name or skill returns the person in under 300 milliseconds. |
| HR-02 | Employee records for HR: joining date, documents and emergency contacts, visible only to HR and the person | P1 | Government ID numbers are stored masked, showing only the last 4 digits. |
| HR-03 | Clock in and out from web and mobile, with the running work-day timer in the top bar | P0 | A forgotten clock-out closes at a set time and is flagged for the manager. |
| HR-04 | Location check-in with photo for field staff | P1 | Location is captured only at clock-in and clock-out, and the employee is told so. |
| HR-05 | Leave types, balances and a holiday calendar per office or state | P1 | Balances update the moment a leave request is approved. |
| HR-06 | Approval flows from templates: leave, expense claim with receipt photo, purchase request | P1 | Each step goes to the right approver by role or department head, and can be approved from the phone. |
| HR-07 | Attendance and leave export for payroll, as Excel or for Tally | P1 | The export for a month matches the attendance report for the same month. |
| HR-08 | Automation rules: when something happens, if conditions match, then act. Example: deal reaches Proposal, send the quote on WhatsApp | P1 | A rule runs within 1 minute of its trigger. Each run and each failure is logged with the reason. |
| HR-09 | Rule library with ready-made rules for sales, support and HR | P1 | A ready-made rule can be switched on in 3 clicks or fewer. |
| HR-10 | Visual builder for multi-step workflows with branches and waits | P2 | A workflow that would trigger itself in a loop is stopped after 10 runs and the admin is told. |

Automation counts against plan limits (see Plans, pricing and limits).

## Functional requirements: Sites, AI and apps

Only company settings are needed at launch. AI features and landing pages arrive within 6 months; full websites, the online store and third-party apps come later.

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| SET-01 | Company profile: name, logo, address, GSTIN, time zone (IST default), currency (INR), date format, language, working week and financial year (April to March) | P0 | Every date, amount and report uses these settings. |
| SITE-01 | Landing pages from templates with a lead form, on the company's own domain with free SSL | P1 | A form submission becomes a lead within 1 minute, tagged with the page it came from. |
| SITE-02 | Full website builder with blocks, menus and SEO settings | P2 | Pages score 90 or more on mobile performance in Lighthouse. |
| SITE-03 | Online store: catalog, cart, UPI and card payments, orders flowing into CRM | P2 | A paid order creates a deal and an invoice automatically. |
| AI-01 | Ask AI in the top bar: answers questions about the company's own records | P1 | Answers use only records the person is allowed to see and link to the records used. |
| AI-02 | Summaries of a deal, a long chat thread or a meeting recording | P1 | A deal summary appears in under 10 seconds and can be refreshed. |
| AI-03 | Draft replies, emails and quote text in English or Hindi | P1 | Nothing is sent until a person approves the draft. |
| AI-04 | AI credits per plan, with usage shown to admins | P1 | At 80% of credits the admin is warned; at 100% AI pauses until credits are added. |
| AI-05 | AI controls for admins: switch AI off company-wide or per department | P1 | With AI off, no record data is sent to any AI provider. |
| APP-01 | In-product app list: install or remove integrations, seeing the access each one asks for before install | P1 | An app can reach only the data its granted access allows. |
| APP-02 | Marketplace for third-party developers, with review and revenue share | P2 | No app goes live without passing a security review. |

Policy for AI: customer data is never used to train AI models, and the terms of service say so. Open question: which AI provider, and where its servers sit.

## Mobile app

The Android and iOS apps ship at launch with three jobs done well: today's work, chat and deals. Field staff in India often work on mid-range Android phones and patchy networks, so speed and small size are requirements, not extras.

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| MOB-01 | Android and iOS apps from one codebase | P0 | Both apps pass store review and support the same features at launch. |
| MOB-02 | Today screen: tasks due, meetings, approvals waiting and the clock-in button | P0 | Opens in under 2 seconds on a mid-range Android phone. |
| MOB-03 | Chat with push notifications, voice notes, photos and files | P0 | A push arrives within 5 seconds of the message when the phone is online. |
| MOB-04 | Deal and contact pages: view, edit, call, open WhatsApp and log a visit | P0 | A call made from the app is logged on the contact automatically. |
| MOB-05 | Small and light: app download under 40 MB, usable on slow 3G-class networks | P0 | Core screens load within 5 seconds on a throttled 3G connection. |
| MOB-06 | Approvals and location check-in from the phone (see HR-04 and HR-06) | P1 | An approver can approve or reject in two taps from the notification. |
| MOB-07 | Offline reading of recent records and offline edits that sync later | P1 | When two edits clash, the person sees both versions and chooses. |
| MOB-08 | Fingerprint or face lock, and remote sign-out of a lost phone by an admin | P1 | Remote sign-out removes company data from the phone at its next connection. |
| MOB-09 | Scan a visiting card or receipt to create a contact or expense claim | P2 | Name, phone and email are read from a printed card with 90% field accuracy. |

Open question: lowest Android and iOS versions to support. Proposal: Android 9 and iOS 16.

## Admin control panel (customer side)

Each customer's admins run their own company from this panel; they never see other customers or platform settings. Users, roles, departments, security, the activity log and billing ship at launch; custom fields, the API and partner access follow.

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| ADM-01 | Users: invite by email, phone or CSV, deactivate, and hand a leaver's records to someone else | P0 | Deactivating frees the seat at once and keeps all the person's records. |
| ADM-02 | Kinds of users: employee (uses a seat), guest (sees only shared workgroups, no seat), partner (limited admin, no seat) | P0 | A guest can never open a record outside the workgroups shared with them. |
| ADM-03 | Seats: usage shown, seats bought in-app with a prorated GST invoice, invites blocked when seats run out | P0 | The invite screen offers "Add seats" when no seat is free. |
| ADM-04 | Owner and admins: one owner (transferable), admins up to the plan's limit, admins cannot read private chats | P0 | No admin screen or export includes the text of private chats. |
| ADM-05 | Roles and permissions for CRM and tasks (model in Roles and permissions) | P0 | A change to a role applies to everyone in it on their next request. For leads, deals, contacts, companies, quotes and invoices a role sets view, edit and delete at none, own records, own and shared, or all, and add, import and export as yes or no. Lists, counts, search, boards, the dashboard and the API show only what the role allows; a record outside the role looks as if it does not exist. Several roles give the highest level. The owner and admins reach everything. Converting a lead needs "add" for each record type it creates. Pipelines, stages, custom fields, form layouts, automation and other CRM settings each have their own yes-or-no right. A duplicate warning tells a person that a record outside their role exists, and who has it, without showing it. Quote and invoice numbers stay one series for the company. |
| ADM-06 | Roles and permissions for every other module, plus record rules such as "own territory only" | P1 | Record rules apply in lists, search, reports, exports and the API alike. |
| ADM-07 | Departments: a tree with heads, drag to rearrange, import from Excel, and a setting for who may edit it | P0 | Approvals and escalations follow the tree the moment it changes. |
| ADM-08 | Security basics: required two-step sign-in with a deadline, password rules, idle sign-out, sign-in alerts, login history and "sign everyone out" | P0 | After the deadline, a person without two-step sign-in cannot sign in. |
| ADM-09 | Allowed IP addresses by department (admins exempt) and single sign-on with Google or Microsoft | P1 | A sign-in from an address not on the list is blocked and logged. |
| ADM-10 | Activity log of admin actions, sign-ins, exports and support access that nobody can edit or delete | P0 | Entries are kept for at least 1 year and can be filtered and exported. |
| ADM-11 | Data: download the latest backup, export everything (owner approves), close the account with 30 days to export | P0 | An export holds every record, file and setting in Excel or CSV in one zip. |
| ADM-12 | Data requests from the customer's own contacts (access, correction, deletion) handled inside the product | P1 | A deletion request removes the person from CRM, campaigns and backups on the next cycle, and the log records it. |
| ADM-13 | Custom fields, forms, pipelines and stages for each record type | P0 | Custom fields (text, number, money, date, date and time, yes or no, list, multi-list, person, link to a record, address, web address) can be added to leads, deals, contacts, companies, quotes and invoices; they can be required on every save or at chosen stages, and limited to chosen people, who are the only ones who ever receive their values (forms, lists, exports and the API). They appear in forms, list columns, filters, import and export, and carry over when a lead converts. Deleting a field deletes its values after a warning. Forms can be arranged into sections with fields hidden or reordered, by the company (per pipeline for deals) and by each person when allowed; the name and any field required on every save cannot be hidden. Custom fields survive product updates. |
| ADM-14 | Apps, API keys with limited access and expiry dates, and webhooks with retries and a delivery log | P1 | Keys unused for 90 days switch off automatically and the admin is told. |
| ADM-15 | Subscription: plan, usage meters, add-ons, payment method, GST billing details and invoice PDFs | P0 | Admins are warned at 80% of any limit. Upgrades apply at once; downgrades at renewal. |
| ADM-16 | Support access setting: our support may sign in always, only after approval each time, or never | P1 | Every support session shows a banner to the customer and appears in their activity log. |
| ADM-17 | Partner access: invite a partner with limited admin rights, and dismiss them at any time | P1 | A partner cannot remove the customer's admins or switch off two-step sign-in. |

## Super-admin panel (platform side)

The super-admin panel is where you and your staff run the business: customers, plans, money, servers and releases. Everything a staff member does to a customer account needs a reason and lands in a log nobody can edit.

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| SA-01 | Staff accounts with roles: owner, platform admin, support, billing, engineer | P0 | Staff must use two-step sign-in and can sign in only from the office or VPN. |
| SA-02 | Overview: MRR, paying customers, trials, churn, seats, MRR by month, customers by status, jobs and a "needs attention" list | P0 | Numbers refresh at least every 5 minutes and match the tenant and billing lists. |
| SA-03 | Tenant list with search by company, domain, email or GSTIN and filters for plan, status, region, server and partner | P0 | Statuses are Active, Trial, Past due, Suspended and Trial ended, each with a count. |
| SA-04 | Tenant page: licence, usage, modules, owner and admins, health, activity; actions to change plan, extend a trial, suspend, move server or restore a backup | P0 | Every action asks for a reason and writes to the audit log. |
| SA-05 | Log in as a customer's admin for support | P0 | Needs a reason and ticket, ends after 60 minutes, shows the customer a banner, and follows their support-access setting (ADM-16). |
| SA-06 | Second-admin approval for deleting a tenant, refunds over ₹50,000 and full data exports | P0 | The action stays pending until a second staff member approves it. |
| SA-07 | Plans and licences: plans, limits, add-ons, trial rules and licence types (paid, trial, NFR, education and NGO) | P0 | A price change applies to new subscriptions; current customers keep their price until renewal. |
| SA-08 | Billing: monthly or yearly subscriptions, prorations, GST invoices, UPI autopay, cards, NACH and net banking, credits and refunds | P0 | Each invoice shows CGST and SGST or IGST based on the customer's state. |
| SA-09 | Failed payments: retry schedule with reminders, then read-only, then suspension | P0 | Default steps: day 0 retry and email; day 3 WhatsApp and admin banner; day 7 last retry; day 14 read-only; day 45 suspended. |
| SA-10 | Coupons and GST sales report | P1 | The GST report totals match the sum of invoices for the month. |
| SA-11 | Partners: applications, Gold, Silver and Bronze levels, client tracking, partner trials, NFR licences and monthly commission payouts | P1 | A partner can start a trial only once per client. |
| SA-12 | Servers and jobs: health by server role, tenants per server, alerts, and running, queued and failed jobs with retry | P0 | An alert fires when any disk passes 80% full. |
| SA-13 | Backups: every night at 03:00 IST and before every upgrade, with an offsite copy | P0 | Keep 7 daily, 4 weekly and 12 monthly copies. Restore 20 random backups every week as a test. |
| SA-14 | Releases in waves (staff, 5%, 25%, everyone) with pause, rollback and an upgrade window | P1 | A tenant whose checks fail after upgrade is rolled back automatically. |
| SA-15 | Feature flags by plan, by percentage, for listed tenants or for staff only | P1 | Switching a flag takes effect within 1 minute without a deploy. |
| SA-16 | Staff audit log that nobody can edit or delete | P0 | Each entry records who, what, which tenant, why and when. |
| SA-17 | Public status page and incident notices to customers | P1 | An incident posted by staff shows on the status page and as an in-app banner within 2 minutes. |

## Plans, pricing and limits

Each plan has one flat monthly price with a user cap, like Bitrix24; extra users and storage are add-ons. This table is the single source of truth for limits, and the designs must match it. Prices are placeholders from the designs, before 18% GST.

| Limit | Free | Start | Standard | Professional | Enterprise |
|---|---|---|---|---|---|
| Price per month (₹, before GST) | 0 | 2,490 | 6,990 | 13,990 | Custom |
| Users included | 5 | 10 | 50 | 100 | 250 and up |
| Admins | 1 | 2 | 3 | 5 | Unlimited |
| Storage | 5 GB | 50 GB | 100 GB | 1 TB | Unlimited |
| CRM pipelines | 1 | 2 | 10 | Unlimited | Unlimited |
| Automation rules | None | 20 | 200 | Unlimited | Unlimited |
| Contact center channels | 2 | 4 | All | All | All |
| Telephony minutes per month | None | 500 | 1,000 | 2,000 | Custom |
| Sites | 1 | 3 | 10 | Unlimited | Unlimited |
| AI credits per month | 200 | 1,000 | 5,000 | 10,000 | Custom |
| REST API and webhooks | No | Yes | Yes | Yes | Yes |
| Allowed IP addresses, full audit log | No | No | No | Yes | Yes |
| Inventory | No | No | No | Add-on | Yes |
| Support | Help center | Email | Chat | Priority chat | Account manager |

**Add-ons** (monthly, before GST): extra user ₹249; extra 50 GB storage ₹999; 2,000 telephony minutes ₹1,800; 5,000 AI credits ₹1,499; inventory ₹2,990.

**Billing rules:**
- Monthly or yearly billing. Yearly is 12 times the monthly price for now (open question: offer a yearly discount?).
- Upgrades apply at once with a prorated invoice. Downgrades apply at renewal.
- Price changes apply to new subscriptions. Current customers keep their price until renewal.
- Admins are warned at 80% of any limit. At 100%, new items are blocked, never existing data.

**Trials and licence types:**
- New companies get a 15-day Professional trial with no card. After it ends they drop to Free and keep their data; the admin picks which 5 users stay active.
- A partner can give a client one 30-day trial, once per client.
- Licence types: Paid, Trial, NFR (free, for a partner's own team, not for resale) and Education or NGO (50% off).

**Spec bug to fix:** the designs show Sharma Textiles on Professional with 25 seats and 100 GB. By this table it should show 18 of 100 users and 1 TB, with no extra-user add-on.

## Roles and permissions model

Access comes from roles: for each record type, a role sets what a person may view, add, edit, delete, export and import, at one of four levels. Checks run on the server for every request, so the screen, search, reports, exports, the API and AI all see the same rights.

| Level | What the person can reach |
|---|---|
| None | Nothing of this record type |
| Own | Records they are responsible for |
| Department | Their own records plus those of their department and its sub-departments |
| All | Every record of this type in the company |

**Rules:**
1. A person with several roles gets the higher level for each action.
2. Record rules narrow access further, for example "only deals in their own territory". They apply everywhere, including search and exports.
3. Sensitive fields, such as deal amounts, are hidden unless the role has the matching extra right.
4. Extra rights are yes-or-no switches per module, such as "mark deals as won" or "change CRM settings".
5. New companies start with these roles: Admin, Sales manager, Sales rep, Accountant, HR manager, Support agent, Store keeper, Supervisor and Everyone.
6. An API key can never do more than the person who created it.

**Who can do what:**

| Action | Owner | Admin | Partner | Employee | Guest | Our support staff |
|---|---|---|---|---|---|---|
| See records | All | All | By role | By role | Shared workgroups only | Only in a logged support session |
| Change company settings | Yes | Yes | Yes | No | No | Only in a logged support session |
| Add or remove users | Yes | Yes | Yes | No | No | No |
| Make someone an admin or remove an admin | Yes | Yes | No | No | No | No |
| Switch off two-step sign-in for someone | Yes | Yes | No | No | No | No |
| Read other people's private chats | No | No | No | No | No | No |
| Approve a full data export | Yes | No | No | No | No | No |
| Transfer ownership or close the account | Yes | No | No | No | No | No |

The partner limits follow Bitrix24's partner model; the Roles and permissions screen in Figma shows the Sales rep role as the worked example.

## Non-functional requirements

The product must feel fast on Indian mobile networks, stay up 99.9% of each month, and keep every customer's data apart from every other's. Targets below are proposals for the engineering team to confirm.

| Area | Requirement | Target |
|---|---|---|
| Speed, pages | Main screens usable on a 4G connection in India | Under 2 seconds for 75% of page loads |
| Speed, server | Time for the server to answer | 95% of reads under 300 ms, writes under 600 ms |
| Scale per company | Records one company can hold without slowing down | 1 million CRM records, 250 active users at once |
| Scale, platform | Companies on the platform without redesign | 5,000 companies |
| Uptime | Workspace app available, planned maintenance excluded | 99.9% a month (about 43 minutes of downtime) |
| Maintenance | Planned work announced and kept to a window | Saturday 02:00 to 05:00 IST, announced 72 hours ahead |
| Data loss on failure | Most data that could be lost (RPO) | 15 minutes, using point-in-time database recovery |
| Time to recover | Longest time to restore service (RTO) | 4 hours |
| Tenant isolation | One company can never read another's data | Automated isolation tests run on every release |
| Encryption | Data in transit and at rest | TLS 1.2 or newer; AES-256 at rest |
| Passwords and sign-in | Strong hashing, lockout after failed attempts, two-step sign-in | Account locked for 15 minutes after 10 failures |
| Security testing | Independent penetration test and patching | Test every year; critical fixes within 7 days |
| Hosting | Where data lives | India, with backups in a second Indian region |
| Logs | Personal data kept out of logs | Logs carry record IDs, never message text or ID numbers |
| Accessibility | Usable by keyboard and screen reader | WCAG 2.1 level AA; text contrast at least 4.5 to 1 |
| Language and format | Indian defaults | English at launch, Hindi within 6 months; ₹1,67,880 style numbers; IST; DD MMM YYYY dates; +91 phones |
| Browsers | Supported desktop browsers | Latest 2 versions of Chrome, Edge, Firefox and Safari |
| Screen sizes | Web app layouts | Designed at 1280 px, works down to 768 px tablets |
| Email | Mail from the product reaches inboxes | SPF, DKIM and DMARC on every sending domain |
| First run | A new admin can set up and invite the team quickly | Under 10 minutes, guided by a setup checklist |

## Compliance in India

Four sets of rules shape the product: the DPDP privacy law, RBI rules on recurring payments, GST e-invoicing and CERT-In's security directions. The RBI rule changes the current design: charges above ₹15,000, including Professional monthly with GST and every yearly plan, cannot be taken silently by UPI autopay. This is product guidance, not legal advice; confirm each point with a lawyer and a chartered accountant.

| Rule | What it requires | What the product must do | Source |
|---|---|---|---|
| DPDP Act 2023 and DPDP Rules 2025 | Rules notified 14 November 2025. Consent-manager rules apply from November 2026; the main duties (notice, consent, rights, breach reporting, retention) from May 2027. People's requests must be handled within 90 days. Fines reach ₹250 crore for weak security safeguards. | We are a data processor for our customers' CRM data and a data fiduciary for our own account data. Ship a data processing agreement, consent and opt-out records for campaigns (CRM-16), in-product handling of access, correction and deletion requests (ADM-12), and breach alerts to affected customers without delay. | PIB summary, Legal 500 timeline |
| RBI e-mandate framework, 21 April 2026 | Covers recurring payments by card, prepaid wallet and UPI. Charges up to ₹15,000 can run without extra authentication; above that the customer must authenticate each charge. The bank notifies the customer at least 24 hours before each debit, and the customer can opt out. | Charges up to ₹15,000 including GST (Start or Standard, monthly) can use autopay. For Professional monthly (₹16,508 with GST) and every yearly plan, ask the customer to approve each charge, or offer a NACH bank mandate (outside this framework; confirm with the payment gateway). Show the next charge date and amount in Subscription. | RBI directions |
| GST e-invoicing | Required for businesses whose turnover exceeded ₹5 crore in any year since 2017-18 (from 1 August 2023). From 1 April 2025, businesses at ₹10 crore or more must report each invoice within 30 days or the portal rejects it. | CRM-12 generates the IRN and QR code. Warn the customer when an invoice nears 30 days without an IRN. Our own invoices need IRNs once our turnover passes ₹5 crore. | TaxGuru |
| CERT-In directions, 2022 | Service providers and companies must report listed cyber incidents within 6 hours, keep logs of their IT systems for a rolling 180 days with a copy accessible in India, and sync clocks to NIC or NPL time servers. | Keep platform logs 180 days in India, run a 6-hour incident runbook with a named contact, and point servers at NIC or NPL time servers. | ManageEngine summary |

Open questions for counsel: the deadline for telling the Data Protection Board about a breach, and how long DPDP requires logs to be kept.

## Integrations and API

WhatsApp, payments, email and SMS are needed on day one, because Indian customers sell and get paid through them. Every other integration, and every partner app, is built on the same public API and webhooks that customers get.

| Integration | What it does | Priority |
|---|---|---|
| WhatsApp Business Platform | Contact center inbox, approved message templates, quote and invoice sharing, campaigns | P0 |
| Payment gateway (Razorpay or similar) | Payment links on customers' invoices, and our own subscription billing by UPI, card and NACH | P0 |
| Email | Sync Gmail and Outlook mailboxes to CRM; send system mail through a delivery service | P0 |
| SMS with DLT-registered templates | Sign-in codes and alerts, following TRAI's template registration rules | P0 |
| Google Workspace and Microsoft 365 | Single sign-on, two-way calendar sync, attach Drive and OneDrive files | P1 |
| Tally Prime | Sync customers, products, invoices and payments both ways | P1 |
| IndiaMART and other lead marketplaces | Pull enquiries in as leads within 5 minutes | P1 |
| Cloud telephony (Exotel, Knowlarity or MyOperator) | Click to call, call logs and recordings on the contact | P1 |
| GST service provider | E-invoice IRN and QR code, e-way bills | P1 |
| Shipping (Shiprocket or Delhivery) | Create shipments from an invoice and show tracking on the deal | P2 |
| Zapier and Make | No-code links to other tools, through our API | P2 |

**REST API requirements:**
- Covers every core record: leads, deals, contacts, companies, products, quotes, invoices, tasks, projects, users and departments.
- Versioned paths (`/api/v1/`), JSON, page-by-page lists, and idempotency keys so a retried create never makes a duplicate.
- Sign-in by OAuth 2.0 for apps and by API keys with limited access for scripts. A key can never exceed its creator's rights.
- Proposed rate limit: 600 requests a minute per company, with clear limit headers.
- Public OpenAPI documentation and a free sandbox workspace for partners and developers.

**Webhook requirements:**
- Events such as lead created, deal stage changed, deal won, invoice paid and task completed.
- Each call is signed (HMAC) so the receiver can verify it came from us.
- Failed deliveries retry with growing gaps for 24 hours, then the webhook pauses and admins are told.
- A delivery log shows every attempt, its response code and its payload for 30 days.

## UX standards and design system

The Figma file looks right but is not yet a reliable build spec: it has no tokens, few components, no empty, error or loading states, and some numbers that contradict each other. Engineering should not start a module until its screens pass the checklist below.

**Visual base (Frappe UI style):** Inter, 13 px body text; text #171717, muted #6B6B6B, borders #E5E5E5, links #1D4ED8; sidebar #F8F8F8 with the current page at #E8E8E8; corners 6, 8 and 10 px; spacing in steps of 4 px.

**Design system to build in Figma before handoff:**
- Colour variables and text styles, with every layer linked to them.
- Components with variants: ❖ Button (primary, secondary, danger; small, medium), ❖ Status_Chip (green, orange, blue, purple, red, grey), ❖ Avatar, ❖ KPI_Tile, ❖ Card, ❖ Toggle, ❖ Tabs, ❖ Input, ❖ Table_Row, ❖ Empty_State, ❖ Error_Banner, ❖ Skeleton, ❖ Modal, ❖ Toast.
- Meaningful layer names (Header_Bar, Filter_Row, Seats_Card) instead of Row, Stack and Box.
- Frame names as Module / Screen / State, for example "CRM / Leads / Empty".

**States every screen must show:**

| State | When it appears | What it shows |
|---|---|---|
| First use | The company has no records of this kind yet | What the screen is for, one main action, and an import option |
| No results | Filters or search match nothing | The active filters and a "Clear filters" action |
| Loading | Data is on its way | Grey placeholder shapes in the layout, never a blank page |
| Error | The server or network fails | A banner with the reason in plain words and a "Try again" button |
| No access | The person's role does not allow this screen | Who to ask, by name of the admin |
| Limit reached | A plan limit is hit | Which limit, current usage, and an "Upgrade" or "Buy add-on" action |

**Screen sizes:** 1280 px is the design width. At 1024 px the sidebar shrinks to icons. At 768 px layouts turn into one column and wide tables become card lists.

**Writing:** sentence case, plain words, verbs on buttons ("Add seats", not "Seat management"), Indian number and date formats.

**Known spec bugs in the current Figma file:**
- [ ] Sharma Textiles shows Professional with 25 seats and 100 GB; the plan table says 100 users and 1 TB. Fix the Tenants list, Tenant page, Subscription, Users and admins, and the seat entries in both activity logs.
- [ ] Subscription shows UPI autopay with a ₹2,50,000 mandate for a yearly charge; RBI rules need customer approval above ₹15,000 (see Compliance).
- [ ] Super-admin Overview says 7 failed payments worth ₹1.9 lakh; Billing says ₹1.4 lakh and lists 6 rows adding up to about ₹1.33 lakh.
- [ ] Overview counts 1,042 paying companies, while the Plans screen's tenant counts, which include 318 on Free, also add up to 1,042. Define "paying" once and use it everywhere.
- [ ] Between 51% and 86% of frames in each section have generic names, and about 230 chips and 370 buttons are plain frames instead of components.
- [ ] No empty, error or loading states and no tablet layouts exist yet.

## Technical architecture (proposed)

> **Superseded 3 Dec 2026 by [ARCHITECTURE.md](ARCHITECTURE.md).** We build our own TypeScript stack (Next.js, NestJS, PostgreSQL) instead of Frappe, and all companies share one database protected by row-level security, instead of one database per company. The data entities below still apply.

The proposed base is Frappe Framework (Python, MariaDB, Redis) with the Vue-based Frappe UI, because its multi-site design already gives each company its own database. The final choice is still open (see Risks, open questions and decisions).

Layers (each company gets its own database; one control plane runs them all):
- **Clients:** web app (employees and admins), mobile apps (Android and iOS), API clients (partner apps, Zapier).
- **Edge:** CDN, TLS and proxy; sends `company.[your-domain]` to that company's data.
- **App servers** (API, permissions and business rules), **realtime server** (chat, live updates and notifications), **job workers** (email, WhatsApp, AI, imports, automation) calling **outside services** (WhatsApp, payments, email, SMS, GST, telephony, AI).
- **Database:** one database per company (MariaDB). **Cache and queues:** Redis. **Files and search:** object storage and search, in India. **Backups:** all company data nightly, copied to a second region.
- **Control plane (the super-admin panel):** creates companies, sets plans and billing, upgrades in waves, watches health; provisions, upgrades and backs up the databases.

**Multi-tenancy rules:**
- One database per company, named by tenant ID; no query may span two companies' databases.
- Files and search indexes are kept apart per company the same way.
- Big customers can move to a dedicated server without code changes.
- Hosting in an Indian cloud region, with backups and log copies in a second Indian region.
- Three environments: development, staging and production. Releases reach production in waves (see SA-14).

**Key data entities:** the customer's own business partners are called Accounts in the data model, so they are never confused with the tenant company.

| Area | Entities |
|---|---|
| Platform | Tenant, Plan, Subscription, Platform invoice, Partner, Staff user, Audit entry, Feature flag, Release |
| People and access | User, Department, Role, Permission rule, Session, API key, Webhook |
| CRM | Lead, Account, Contact, Deal, Pipeline, Stage, Activity, Product, Price list, Quote, Invoice, Payment |
| Work | Project, Task, Checklist item, Time entry, Approval request |
| Collaboration | Chat, Message, Post, Comment, Event, File, Folder, Knowledge page |
| Automation and AI | Automation rule, Rule run, AI request, Credit balance |

## Success metrics and analytics

The one number to watch is weekly active companies: paying companies where at least 5 people did real work in the product that week. Targets below are proposals to set against your business plan.

| Metric | Definition | Proposed target |
|---|---|---|
| Weekly active companies | Paying companies with 5 or more people sending a message, updating a task or updating a deal in the week | 70% of paying companies |
| Activation | New companies with 5 or more active users in their first 7 days | 40% |
| Time to first value | Time from sign-up to the first deal or task created | Median under 30 minutes |
| Trial to paid | Trials that become paying within 30 days of starting | 15% |
| Monthly churn | Paying companies that cancel or stop paying in the month | Under 2% |
| Net revenue retention | This month's revenue from customers of 12 months ago, divided by their revenue then | Above 100% |
| Mobile use | Active users who used the mobile app in the week | 50% |
| Partner-sourced sales | New paying companies brought in by partners | 30% |
| Support response | Time to first reply on a support ticket | Under 2 working hours |
| Customer satisfaction | Rating after a ticket closes | 4.5 out of 5 or higher |

**Events to record from launch:** company created, user invited, user active, lead created, deal created, deal stage changed, deal won, quote sent, invoice sent, invoice paid, task completed, message sent, plan upgraded, plan downgraded, payment failed and account closed.

Each event carries the company ID, the person's role, the plan and the device. Events never carry message text, customer names or amounts beyond plan prices.

## Risks, open questions and decisions

The biggest risk is scope: Bitrix24 took many years to build its breadth, so launch must hold to the P0 list. The second is trust, because one leak between companies would end the business.

| Risk | What happens | How we reduce it |
|---|---|---|
| Scope too large for the team | Launch slips and quality drops | Ship only P0 items; build on an open-source base; cut before adding people |
| Data leaks between companies | Loss of trust, fines under DPDP | Server-side permission checks, isolation tests on every release, yearly penetration test |
| Open-source licence duties | Some Frappe apps use GPL or AGPL, which can require sharing changed source code | Legal review of every component before use; prefer MIT-licensed parts for closed code |
| WhatsApp costs and policy changes | Margins shrink, campaigns get blocked | Pass message costs through, template approval inside the product, opt-out handling |
| Failed renewals on yearly plans | Revenue loss from the RBI ₹15,000 rule | Renewal reminders, approve-to-pay links, NACH mandates |
| Slow on low-end Android phones | Field staff stop using the app | Speed budgets per screen, tests on real mid-range devices |
| Price pressure from established suites | Slow sales | Partner channel, India-first features, simpler setup |
| Uneven partner quality | Unhappy customers blame the product | Partner certification, levels tied to customer satisfaction |
| AI costs above credit revenue | Losses on heavy AI users | Credits per plan, caching, smaller models for simple tasks |

**Open questions and decisions needed:**
- [ ] Final prices, and whether yearly billing gets a discount.
- [ ] First target industry and region for launch.
- [ ] Build on Frappe Framework or on our own stack (see Technical architecture).
- [ ] AI provider and where its servers are.
- [ ] Office editor for COL-09, and whether its licence allows resale.
- [ ] Lowest Android and iOS versions to support.
- [ ] Free plan: free forever or time-limited?
- [ ] Who gives first-line support: our team, partners, or partners first with us behind them?
- [ ] DPDP breach deadline and log retention, confirmed by counsel.
- [ ] Team size and launch date, to turn the release plan into dates.

## Appendix: screen index and glossary

All 49 designed screens sit in one Figma file, grouped into 8 sections.

| Figma section | Screens |
|---|---|
| Collaboration | Feed, Messenger, Video meeting, Calendar, Drive, Workgroups, Knowledge base |
| CRM and sales | Leads, Deal pipeline, Deal page, Contacts, Contact center, Invoices, Catalog, Marketing, Analytics |
| Tasks and projects | My tasks, Board, Task page, Gantt, Scrum |
| HR and automation | People, Time tracking, Approvals, Automation |
| Sites, AI and settings | Sites, AI assistant, Apps, Settings |
| Mobile app | Today, Chat, Deal |
| Super-admin panel | Overview, Tenants, Tenant page, Plans and licences, Billing and revenue, Partners, Servers and jobs, Releases and flags, Support access and audit |
| Admin control panel | Subscription and invoices, Users and admins, Roles and permissions, Departments, Security, Activity log and data, Custom fields and forms, Apps, API and webhooks |

**Glossary:**

| Term | Meaning |
|---|---|
| Tenant, company, workspace | One customer company and all its data |
| Seat | One paid user place on a plan |
| Owner | The single person with final control of a customer account |
| Partner | A reseller who sells, sets up and supports customers |
| NFR licence | Not-for-resale licence, free, for a partner's own team |
| MRR | Monthly recurring revenue |
| GSTIN | 15-character GST registration number |
| HSN, SAC | Codes that classify goods (HSN) and services (SAC) for GST |
| IRN | Invoice reference number issued by the GST invoice portal for an e-invoice |
| AATO | Aggregate annual turnover, used for GST thresholds |
| E-mandate, AFA | Standing permission for recurring payments; AFA is the extra check, such as a UPI PIN |
| NACH | Bank-account debit mandates run by NPCI |
| DPDP | India's Digital Personal Data Protection Act, 2023 |
| Data fiduciary, data processor | Who decides why data is used, and who handles it on their behalf |
| RPO, RTO | Most data that could be lost, and longest time to recover, after a failure |
| P0, P1, P2 | Launch, within 6 months after launch, later |
