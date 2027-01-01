# Tasks and projects plan: Bitrix24 Tasks functionality

Written 26 Dec 2026. This plan compares the Tasks and Projects sections of Bitrix24, as described in its help centre, with what we have, and says what we build, in which order, and what stays out. It works like [CRM-PLAN.md](CRM-PLAN.md). New requirement IDs are TSK-13 to TSK-21 (see [PRD.md](PRD.md)).

## Sources

**Given by the owner, read in full (11 pages):** helpdesk.bitrix24.com/open/ 20713086 (redirects to 25993867, project features) · 25865519 create a task · 25876799 task features · 25991003 create a project · 26028507 organise teamwork · 25859915 FAQ on new tasks · 26007447 FAQ on projects · 22924302 where materials are stored · 23974300 datasets for tasks and projects · section 47484 projects · bitrix24.com/tools/tasks_and_projects.

**Linked from those pages, read for the exact rules:** 25844487 new task form · 25441190 quick form · 25865167 checklists · 25873619 time tracking · 25869151 status summaries · 25871523 reminders · 25859627 recurring tasks · 25880991 subtasks · 25990819 project permissions · 25990723 invitations · 25977611 projects · 25908803 task permissions · 25886923 search and filters · 26111267 import · 17702090 group actions · 4726803 workload · 17822052 check on completion · 21415178 flows · 18144752 Gantt · 17213602 tags · 4884399 custom fields · 24472204 tasks in CRM.

## Decisions

1. **Where Bitrix24's own pages and our PRD or design differ, Bitrix24 is followed** (owner, 1 Jan 2027: "same as it is written"; before that the PRD won). Five statuses: New (Bitrix24 "Pending"), In progress, Deferred, In review ("Pending review") and Done ("Completed"). Low priority stays as an extra. A task has a chat beside it, with the changes in it. What was compared and built: [TASKS-GAPS.md](TASKS-GAPS.md).
2. **Who sees tasks.** As in Bitrix24, an employee sees the tasks they take part in and those of their projects; the head of a department also sees their people's. Until 1 Jan 2027 everyone saw all tasks. **Tasks, Access permissions** switches it for a role ("View all tasks in their department" and "View all tasks in other departments"). The database enforces it.
3. **Who changes tasks.** As in Bitrix24: the creator, the assignee's or creator's department head, owners and admins change everything. The assignee works on the task (status, checklist ticks, time, comments, files, summaries, tags), may pass it on, and may move the deadline when the task allows it. A role can let assignees edit fully. A project has its own rules for its tasks.
4. **One place decides status.** The task page, list, boards, group actions, subtasks and automation use one function, so approval and the required summary cannot be skipped by dragging a card. CRM rules and workflows ("end tasks") and removing or remapping a board column close tasks as the system and skip both checks.
5. **Working days** come from the company working hours and days off that automation already uses.
6. **Departments (ADM-07)** are built in their small form (name, parent, head, members), because escalation and the department report need them.
7. **Deleting** moves a task and its subtasks to the recycle bin for 30 days.

## The plan

| Phase | ID | What | Done when |
|---|---|---|---|
| 1 | TSK-13 | **Control of a task:** approval on completion, required status summary, status summaries (also from a comment), deadline rules (assignee may change, reason, number of changes, latest date), skip weekends, default deadline, close with subtasks, set and remove a parent | A task with approval that the assignee completes, from any screen, waits in review until the creator accepts it or sends it back |
| 1 | TSK-14 | **Task rights:** creator, assignee, department head, role and project rules; recycle bin | A person without the right gets a plain refusal; a deleted task comes back with its comments and history |
| 1 | TSK-01 | **Files** on a task and on a summary; only the uploader or an admin removes one. Link to a lead, deal, contact, company or invoice from the form | A file opens for everyone who sees the task and for nobody else |
| 1 | TSK-15 | **Several checklists** per task, sub-items, important items, order, move, copy, hide completed | A copied checklist has the same items, all open |
| 1 | TSK-11 | **Time tracking:** timer (one per person), manual records, planned time | Totals in reports match the sum of entries on the tasks |
| 2 | TSK-16 | **List:** roles, filters, wide search, saved views, group actions, favourites, mute, unread comments, waiting for my review, focus mode, export and import | Counts match the list; a group action names what it could not change |
| 2 | TSK-17 | **Custom fields** on tasks | A required field stops a save until it is filled in |
| 3 | TSK-18, TSK-03 | **Projects:** list and project page; goal, dates, tags, owner, moderators, members, public or private, join and leave, permissions, archive, project chat, files and calendar | Only the owner changes permissions; someone who is not a member cannot find a private project |
| 4 | TSK-07 | **Templates and recurring tasks:** daily, weekly, monthly, yearly or when the last one closes; end date, number of runs or by hand; time; days off; history; pause | A missed date is made once, and no date is made twice |
| 4 | TSK-08, ADM-07 | **Reminders** (at a time or before the deadline, in the app), overdue notices, **escalation** to the department head, departments | Escalation follows the department tree |
| 5 | TSK-09 | **Dependencies** of four kinds, planned dates, **Gantt** with drag, critical path and team workload | Moving a task moves the tasks that depend on it |
| 5 | TSK-10 | **Scrum:** backlog, sprints, story points, burndown, velocity | Closing a sprint moves unfinished items to the backlog or the next sprint, as chosen |
| 6 | TSK-12, TSK-19 | **Reports:** time by person and project, on-time completion by person and department, efficiency | On-time share = tasks closed on time ÷ tasks due in the period |
| 6 | TSK-20 | **Flows:** a queue of similar tasks for a team, given out in turn, by a manager, or taken by members; planned time; efficiency with a limit | Two tasks sent at once go to two different people in the queue |
| 6 | TSK-21 | **Stage rules** on a project board: change assignee, add an observer, notify, add a subtask, set the deadline | A card entering the stage runs each rule once |

## Status

**1 Jan 2027:** compared again with 17 Bitrix24 pages and every difference built that does not need an outside service, in migrations 231 to 239: access permissions, short form and deadline presets, several assignees, roles and filters, deadline and planner boards, task chats, template access, new projects with chats, feed, calendar and files, automation on three boards, and guests. See [TASKS-GAPS.md](TASKS-GAPS.md).

All six phases are built (29 Dec 2026): TSK-01 to TSK-05, TSK-07 to TSK-21 and ADM-07 in its small form. Checked with API tests, a browser run of the main flows at desktop width, every screen opened at 1280 px and 390 px, and 10,000 tasks in one company (every list and report under 1.7 s, measured again on 1 Jan 2027).

Known gaps:

- **Email** reminders, rule emails and guest invitations wait in the app's outbox until a mail provider is connected. Guests invited by phone number get no SMS: the link is shown to pass on.
- **Guests** do not create meetings, invite people or use templates, flows, reports, import or export.
- **A task from a message** (TSK-06) works from a chat message only. The company-wide feed and an inbox for email are not built yet, so a rule that posts in the feed works only for tasks in a project.
- **Departments** can be imported from Excel and rearranged by drag and drop (31 Dec 2026). Owners, admins and roles with “Change departments” may edit them (migration 144).
- **Gantt:** a task with subtasks shows as a group bar. Its own dates and links are changed on its task page.
- **Project files** are those of its tasks and the ones added to the project; there is no folder tree (COL-06).

## Not planned, and why

| Bitrix24 feature | Why |
|---|---|
| Cowork (AI) in tasks, tasks from voice messages, AI project reports | The PRD's AI assistant is after launch and no AI provider is chosen |
| Calls and video from a task or a meeting | COL-05 is after launch and needs a provider. Project meetings take a place or a link |
| Company-wide feed, Drive with folders and online documents, open slots, polls | COL-01, COL-06 and COL-08 are after launch. A project has its own feed, files and calendar |
| BI Builder datasets and SQL | CRM-18 (report builder) is not planned; the reports and the export cover the same facts |
| Mobile app | MOB-01 to MOB-05 are after launch; every screen works at phone width |
| Planning poker, stand-up, Scrum epics, a chosen width for the chat | Not in the pages given and not in the PRD |
| Request access to a task from a link | Not in the pages given. Someone without access is told so; any participant or the creator can add them |
| Limits by plan | Plans do not limit tasks yet |
