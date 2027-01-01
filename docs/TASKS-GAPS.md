# Tasks and projects against the Bitrix24 documents

Checked 1 Jan 2027 against the 17 pages the owner gave. The owner's instruction is "same as it is written", so these pages now decide where they differ from decisions 1 and 2 and from "Not planned" in [TASKS-PLAN.md](TASKS-PLAN.md).

**Pages:** sections 47481 and 47484 · 18034564 tasks · 25876799 features · 25865519 create a task · 25844487 new form · 20883624 templates · 25859627 recurring · 25886923 search and filters · 25908803 and 26112931 access · 25991003 create a project · 25977611 projects (25803487 is the same page) · 24633004 FAQ · 26002835 change owner · 25990723 invitations. Linked pages read for exact rules: 18891600, 19247720, 21051536, 21415178, 21840936, 25417622, 25441190, 25865167, 25869151, 25871523, 25990819, 26091979.

**Where the pages contradict each other:** section 47484 describes the old format (public, private and hidden; workgroup or project; publishing to Sites). 25977611 and 24633004 say there is now one format with two types, public and private, and no publishing. The newer pages are followed.

State: **have** before this work · **gap** to build · **built** in this work.

## A. Access permissions (TSK-14): 25908803, 26112931

| What the documents say | State |
|---|---|
| Three standard roles: Full access, Supervisor (heads, automatic), Employee (everyone, automatic); create, clone, rename, delete | built |
| A role is given to a person, a department, a project or a predefined group; several roles: the most permissive wins | built |
| Employees do not see colleagues' tasks; heads always see, edit and delegate their people's tasks | built |
| Assignee rights: edit, delegate, add participant, change assignee, edit checklist, add checklist items | built |
| Creator rights: edit completed task, delete | built |
| Own department and other departments: assign to employees, assign to heads, view, edit, edit completed, delete | built |
| Export, import; templates create, view, edit, delete; create flows; automation rules; manage permissions | built |

## B. A task (TSK-01, 08, 13, 15): 25865519, 25876799, 25844487

| What the documents say | State |
|---|---|
| Approval, deadline rules with reason and limits, skip days off, close with subtasks, default deadline of 5 working days | have |
| Several assignees: one linked task for each | built |
| Another creator makes you the assignee; only admins set a task on behalf of someone for another person | built |
| A required summary is not asked of admins, the creator, or the supervisors of creator, assignee and participants | built |
| Start date and duration give the finish | built |
| Checklists: files, many levels, people on items, numbering, bold, italic and links | built |
| Reminders as a notification or an email | built |
| Short form and detailed form; deadline presets; Ctrl+Enter | built |
| A message becomes a task with the chat's people as observers | built |
| Files, tags, CRM links, parent, subtasks, dependencies, Gantt, time tracking, custom fields, flows | have |

## C. Views, search and filters (TSK-02, 16): 25886923, 18034564

| What the documents say | State |
|---|---|
| Search by name, description, number, people, tags, project, checklist text, CRM record | have |
| Roles with "All roles"; others' tasks only with "Show tasks I don't participate in" | built |
| Almost overdue (due tomorrow); completed tasks with unread messages stay in the list | built |
| Saved filters, public for everyone by an admin; favourites | built (views were private until now) |
| List sorted by latest activity; sort by any column | built |
| Deadline view with Completed, quick task in a column, last working day of the week | built |
| Planner: personal stages, no effect on deadlines, nobody notified | built |
| Calendar, Gantt | have |

## D. Task chat (TSK-05): 25844487

| What the documents say | State |
|---|---|
| A chat beside the task: replies, edit, delete, files, pin, favourites, changes shown as messages | built |
| Task chats in Tasks and in Messenger: list, chat and details side by side, status avatar, search, newest first, counters | built |
| Who hears what: assignee and participants all; creator key events; observers created and completed | built |
| New observers are muted until they write | built |

## E. Templates and recurring tasks (TSK-07): 20883624, 25859627

| What the documents say | State |
|---|---|
| Daily, weekly, monthly, yearly; interval; start; stop by date, count or hand; history; pause | have |
| Task from a template opens the form first; from the arrow beside Create, the form, an existing task, the list | built |
| Access to each template: full or read only, for all, people, departments, projects | built |
| Assign to all new users (set only when it is made); files and reminders in a template; search and filter | built |
| Subtask templates linked to a main template; made with it after a question, or one by one | built |
| Pause, change and open the recurrence from the task; made at the start of the workday by default | built |

## F. Projects (TSK-18): 25991003, 25977611, 24633004, 26002835, 25990819

| What the documents say | State |
|---|---|
| Name, goal, description, moderators, members, public or private, dates, tags, permissions | have |
| Picture, owner chosen at the start, departments and teams as members (later joiners follow a team), restore default permissions | built |
| The owner, a moderator or an admin changes the owner; edit from the list; copy link | built |
| Main chat made with the project and opened first; default tool | built |
| Group chats in a project, moving a chat in, a warning that the person joins the project | built |
| Messenger: Projects tab with a blue and a green counter | built |
| Project notifications to choose; messages deleted by themselves; who may write; history for new members | built |
| Feed with its permissions; calendar with meetings and their chats | built |
| Someone added to a task of a private project gets that task only | built |

## G. Automation (TSK-21): 18034564, 21051536

| What the documents say | State |
|---|---|
| Rules on project stages | built (13 actions) |
| Rules on task statuses and on a person's own Planner; delay, condition, order | built |
| Triggers that move a task | built |

## H. Guests (COL-10): 25990723

| What the documents say | State |
|---|---|
| Invite by a link that can be renewed, by email or phone number; guests chat, work on tasks and join meetings of the project and reach nothing else | built (the SMS itself needs a provider: the link is shown to pass on) |
| The project, its main chat and the guest are marked green; invitations and who joined show in the main chat | built |

## Rule for new tables and routes

A guest is shut out of every table and route by default (migration 239). A new table with row-level security needs its own restrictive `guest_closed` policy, or must be named as open in `guest-access.spec.ts`; a new route is refused to guests unless its handler has `@GuestAllowed()`. The test fails for a table that is neither.

## Cannot be built without an outside service

Calls and video from a chat (COL-05), Cowork and AI reports, SMS invitations, online editing of documents, Market apps and the native mobile app. Email options use the app's own sender, which only keeps messages until a mail service is connected.
