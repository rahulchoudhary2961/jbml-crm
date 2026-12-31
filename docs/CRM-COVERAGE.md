# CRM coverage against the Bitrix24 documents

Updated 26 Dec 2026, branch `feature/crm-docs-parity`. The owner gave links to the Bitrix24 help centre and some guides, and `crm-modules.md`. This page says, document by document, what our CRM does. The number is the page in the help centre (`helpdesk.bitrix24.com/open/<number>`).

- **Built:** works in our CRM.
- **Differs:** built, but the PRD or an earlier decision asks for something else.
- **Not yet:** in the guide, not in our CRM; nobody has decided against it.
- **Provider:** needs an outside account (WhatsApp, email, SMS, phone, payments or e-signature).
- **Not planned:** left out on purpose; the reason is at the end.

On 1 Jan 2027 twelve of the articles were checked again, point by point: the result, with the gaps, is at the top of [crm-modules.md](../crm-modules.md).

## Records

| Document | Status |
|---|---|
| 25766191 CRM overview, 23477678 Implementation steps, informunity guide | **Built** as the parts below |
| 23436088 Leads overview, 19359866 Convert a lead | **Built** (CRM-24, CRM-25) |
| 11315016 Deals overview | **Built** (CRM-06): several contacts with a main one, start date, several lost stages |
| 25888171 Deal amount modes | **Built** (CRM-09): products total or typed by hand |
| 25198874 Contacts, 25763843 Companies | **Built** (CRM-28) |
| 25756747 Client field | **Built** (CRM-06, CRM-28): search, several contacts, a new contact or company made inside the form |
| 17720892 Repeat leads and deals | **Built** (CRM-30), with all three ways to treat a known client |
| 25850555 Recurring deals | **Built** (CRM-37): days to years, once, after a wait, or now |
| 23040158 Create an element from another | **Built** (CRM-39): deal from a quote, quote and invoice from a deal, invoice from a quote, with custom fields |
| 21458972 Universal activity | **Built** (CRM-31). Sending from an activity: **Provider**. Booking a meeting room: **not planned** |
| 11432910 Workflow actions for CRM | **Built** as rules and workflow steps (CRM-44, CRM-46). Google Ads audience and payment link: **Provider** |
| 18435900 Counters, 16772374 Focus mode | **Built** (CRM-32), also for invoices and own record types |
| 12012290 Observers | **Built** (CRM-25, COL-03) on every kind of record, with a chat about the record |
| 25369406 Merge duplicates | **Differs** (CRM-01, CRM-22): one equal phone, email or GSTIN is enough; Bitrix24 can ask for more. Leads, contacts, companies and deals can be merged. Quotes and own record types: **not yet**. Invoices: **not planned**, because each number must stay (CRM-11) |
| 13365744 Automatic merging | **Built** (CRM-22), off until a company turns it on |
| 7392957 Exceptions | **Differs** (CRM-35): adding a number or email never deletes a record |
| 12831197 Segments | **Not planned** now: part of marketing (CRM-16). Saved views and filters do the choosing |

## Lists, boards and forms of records

| Document | Status |
|---|---|
| 21264758 Group actions | **Built** (CRM-25, CRM-34), also restart rules and merge. Calls and mailings: **Provider** |
| 19815732 Import | **Built** (CRM-34): leads, contacts, companies, deals, quotes, invoices, products, own record types. Invoices **differ**: the company's next number is given and the old one kept beside it (CRM-11) |
| 21922640 Kanban view, 25875327 Item forms in Kanban | **Built** (CRM-03, CRM-06): quick add with chosen fields, card fields per person or for everyone. Ticking cards for a group action: **not yet**, the list does it |
| 20739996 Pipelines | **Built** (CRM-36) |
| 20986600 Tunnels | **Built** (CRM-36, CRM-44) |
| 21656894 Statuses and dropdowns | **Built** (CRM-27), with the original name restored on request |
| 22879716 Item form, 25791235 Form layout | **Built** (ADM-13): sections, own layouts, layouts for chosen people |
| 17178118 Required fields | **Built** (CRM-24, CRM-39, ADM-13), always or from a stage; quotes and invoices too. A payment or the customer's own answer is never held back |
| 24127550 Role permissions | **Built** (ADM-05). By department: **not planned** yet (ADM-07) |

## Products, quotes, invoices and documents

| Document | Status |
|---|---|
| 14303190 Products on an item | **Built** (CRM-09): catalogue with sections and photos. Choosing the columns of the product table: **not yet**. Variants, stock and price lists: **not planned** (CRM-10) |
| 25386568 Inventory permissions | **Built** for the catalogue (CRM-09, ADM-05). Warehouses: **not planned** |
| 26106459 Product form layout | **Built** (ADM-13): own fields, layout, and who may change it |
| 23983130 Estimates, 15494182 Invoices | **Built** (CRM-39): nothing is stored and no number is used until Save. Sending by the app: **Provider** |
| 19441484 Documents | **Built** (CRM-40). PDFs use the standard layout, not that of an uploaded Word file |

## CRM forms

| Document | Status |
|---|---|
| 24977144 Create and configure forms | **Built** (CRM-01). Callback and Facebook or VK forms: **Provider** |
| 17779282 Form design | **Built**. Own fonts and background pictures: **not planned** |
| 24300716 Show rules | **Built**, with several conditions |
| 25071358 Autocomplete | **Built** |
| 22973334 and 25764959 Personalised forms | **Built**: personal links for 14 days. Sending them by a rule: **Provider**. The middle-name tag is left out, because contacts have no middle name |

## Automation

| Document | Status |
|---|---|
| 24545552 Rules, 21174186 Time settings, 21509930 Conditions, 19890506 Copy and move | **Built** (CRM-44) |
| 14953192 Variables and constants, 14954920 Edit variable and Math | **Built** (CRM-44) |
| 21756756 Employee alerts (a post in the Feed waits for the Feed), 22396442 Workflow items, 25834667 Products, 25846259 Workflow automation, 22531546 Repeat sales | **Built** (CRM-44). AI and booking rules: **not planned** |
| 24369266 Paperwork | Create document, get and modify details **built**. Submit for signing: **Provider** (e-signature) |
| 22735416 Helper rules | **Built** (CRM-44): product, record, task, payment and employee information, generate code. Payment link: **Provider**. QR code and list item information: **not planned** |
| 25802595 Customer communication, 21810590 Customer information | Tasks and to-dos **built**. Messages, calls and mailings: **Provider** |
| 24564704 Triggers, 22400520 Workflow item triggers | **Built** (CRM-45) |
| 24828772 Paperwork triggers | Document made or viewed **built**. The three signing triggers: **Provider** (e-signature) |
| 21270284 Customer communication triggers | Form triggers **built**. Calls, email and messages: **Provider** |
| 19487646 Test mode, 19491860 Demo deal | **Built** (CRM-45), with saved test logs. Testing on a real deal: **not planned** now, it waits for a message channel |
| 23390810 Classic and conversion funnels | **Built** (CRM-43) |
| 17782494 Sales plan | **Built** (CRM-43): month, quarter, half-year or year, per person, pipeline or company |
| Workflow actions (blog), intervolga guide | **Built** (CRM-46): steps, states, loops and approvals. Running own code: **not planned** |
| izaap and webmatrik guides | **Built** as the rules above |
| intreface guide | The page no longer exists (404), so it could not be read |

## Not planned

| Part | Why |
|---|---|
| AI and CoPilot, booking, online store, Market apps | Not in the PRD for the CRM |
| Mobile CRM | Has its own requirements (MOB) |
| Department rights | The app has no departments yet (ADM-07) |
| Price lists, variants, stock | After launch (CRM-10) |
| QR code rule | Its picture is only useful in a message to the customer, which needs a provider. Documents already have a UPI QR code |
| List item information rule | The app has no separate lists; own record types take their place (CRM-47) |
| Marketing segments and mailings | After launch (CRM-16), and need a provider |

---

# Older detail (16 Dec 2026): Bitrix24 lead list (`crm-modules.md`) against our CRM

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
