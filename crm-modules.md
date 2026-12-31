# Check of the CRM against 12 Bitrix24 help articles (1 Jan 2027)

Tested on `feature/crm-docs-parity` with the tasks work merged in. **Built** was checked by reading the code and its API tests, not by clicking through in a browser. **Added** was built after that check, has API tests, and its screens were tried in headless Edge with a throwaway company (a production build of the web app).

**One rule of our own:** when "My company" is changed on a saved quote or invoice, it gets the next number of the new company (see 24353440 below).

Article numbers are pages at `helpdesk.bitrix24.com/open/<number>`.

## 23477678 CRM implementation steps
Built: dropdowns and stages, products and sections, units, GST rates on products, email templates, company profile, roles, import, web forms, mode without leads.
Left out: telephony, mailbox, Market apps (need providers). A tax list of our own is not needed: GST rates are on each product.

## 22879716 CRM item form
Built: fields beside a timeline, sections, own, standard and named layouts, custom fields, field tooltip (250 characters), required at a stage, visible to chosen people, tabs hidden and reordered, stage from the form, create from another record, documents, activities.
Left out: calls, SMS, chat apps, meeting room booking. **Added:** named layouts for departments, which the departments under them get too. One given to the person by name comes first, then their nearest department, then one for everyone.

## 24207198 CRM mode
Built: with or without leads, chosen by people with the CRM settings right. Differs: we start with leads, Bitrix24 starts without.
**Added:** switching to "without leads" can turn the leads in progress into deals, asking: contact, company or both; which pipeline; mark planned activities done or keep them open. Differs: keeping them as leads is the default (PRD CRM-38: switching keeps all data), and leads that cannot convert are named and stay leads.

## 24977144 and 25311354 CRM forms, and their list
Built: fields, required, hints, consent, show rules, what a form creates, duplicate handling, active deal, after-sending message, redirect or reset, spam check, hidden tags, Google Analytics, queue of responsible people, language, design, ready-made forms, personal links, copy, delete, open and close, embed code, search, limit of forms.
Differs: one matching phone or email is a duplicate (Bitrix24 needs two of three).
**Added (list):** views, submissions and conversion for 14 days, the two-week trend, who opened or closed a form and when, reset of counters, open, close or delete several at once.
Left out: callback, Facebook lead ads, payments in forms. Choosing and reordering list columns: our list is cards, not a table.

## 24487328 Other CRM settings
Built: products outside the catalogue (switch), repeat leads, duplicate search and automatic merging, recycle bin, currencies, completed activities stay on the record, tasks stay when a record is deleted, a new record is saved on conversion.
**Added:** usual deal length (a new deal without a close date gets one that many days out), and a switch that dates a deal the day it is won or lost. Both are off until set. The usual length does not apply to imported deals (a file's blank stays blank) or to deals made by a recurring schedule (which has its own dates).
**Added:** default list or board view for leads, deals, and quotes and invoices; choosing which kinds of planned activity a lead's conversion marks done (the rest move to the new record).
**Added:** relative times on the lead, deal and contact lists; an overdue mark on lead cards goes away after 30, 60 or 90 days (the to-do stays; deal cards show no such mark).
**Added:** customer name format, in CRM settings: "Amit Sharma", "Mr. Sharma" or "Sharma Amit", for leads and contacts on screen. Emails, printed documents, Excel files and the duplicate search keep the full name. Bitrix24 also has a version with a middle name, which we do not store.
**Added (ADM-10):** an activity log of sign-ins, settings and user changes, exports, deletions and, when switched on, record views with a grouping time. Nobody can edit or delete an entry.
Left out: SMS, calendar events for calls, sending to outside email addresses, "Sent by" signature, telephony link format, old dropdown lists, rules for Market apps. Recycle bin per type: we keep every type.

## 24353440 Company details
Built: name, GSTIN, PAN, state, address, phone, email, bank accounts with a default, logo, stamp, signature, who may change them.
Added: several own companies (Settings → Company profile → Your companies), each with its own GSTIN, state, address, terms, bank accounts, logo, stamp, signature and number series; a default seller; "My company" on new quotes, invoices and deal documents, and as a column, a filter and an export column. GST splits by the state of the company that sells. A quote is billed by the company that quoted.
**Added:** "My company" can be changed on a saved quote or invoice, until a payment is recorded or it is cancelled. It then gets the next number of the new company, its GST is worked out again, and the change is in its history. The old number of a document that was sent is never given to another one. An import names the company per row or for the whole file, a web form that makes quotes has its own seller, and so has the automation rule that makes a quote or invoice.
The number prefix is one or two characters, so an invoice number stays within the 16 that GST allows.
**Added:** website on the company profile, and as a document merge field.

## 25461591 Document templates
Built: own templates in text or Word, built-in ones, company, logo, bank, stamp, signature and QR choices, document numbering from the record.
**Added:** switching a template off, sort order, binding a template to deal pipelines.
**Added:** access by employee or department (a department includes those under it; the owner and admins use any).
**Added:** a template can print only goods or only services, with a total of those lines. Products now have a type (goods or service); a line typed by hand goes by its code, as every SAC starts with 99. This is for deal and quote templates: an invoice always lists everything it bills.
Left out: templates of other countries, per-country formats (India formats only).

## 25770635 Detail templates
**Added (CRM-08):** Settings, Detail templates. Three to start with (individual, sole proprietor, company or LLP) and your own: name, on or off, sort order, fields to add, rename and reorder, and the one new contacts or new companies start with. Each client uses one, chosen on its form. PAN, GSTIN, CIN, LLPIN, TAN and Udyam number are checked for their format. A sole proprietor billed without a company uses their own GSTIN and state. Quotes and invoices keep the details as billed, and documents print them with the field "Client details".
Added: several sets of legal details per client, one of them the default, chosen on each quote and invoice. Imports, web forms and lead conversion fill the details, and exports carry them.
**Added:** a client's further sets have their own columns in exports ("Details 2: Set name", "Details 2: Set GSTIN" and so on), and imports read the same columns. A deal's document asks which of the client's details to use.

## 25909195 Create from another record
Built: all seven results from a lead; quote and invoice from a deal; deal and invoice from a quote; products and custom fields carry over; fields the new record lacks can be created; permissions checked; shown on the timeline.

## 25755219 CRM FAQ
Built: hide standard fields, limit a custom field to people, delete a custom field with its data, separate responsible person per record, merge needs edit and delete rights, CSV and Excel import and export with rights, inactive products cannot be picked, currencies and rates, editing an activity needs edit rights on its record.
Differs: an activity belongs to one record, so there is no several-records rule. Rule events always show.
Differs: workflow events are not written to our timelines at all (they have their own Workflows box on the record), so there is nothing to switch off.

## Permissions of 25198874 Contacts
Built: contact types (editable), manual, import and form creation, rights, hide company details through layouts, filters, history, export with "include in export", company and deal links, activities.
Differs: there is no single "Dependencies" tab; linked deals, quotes, invoices, tasks and the source lead show in their own boxes.

---

# Bitrix24 CRM: client-side modules on the Leads list page

**Portal page:** `https://jbmlsolutions.bitrix24.in/crm/lead/category/0/` (title "(81) Leads", list view)
**Captured:** 2026-12-16 via the Chrome DevTools Protocol on port 9222. Nothing was clicked, reloaded or changed. Sources came from `Debugger.getScriptSource`, and live config from `Runtime.evaluate`.
**Scope:** every script whose URL contains `/crm/`. That is 44 entries: 43 bundles under `/bitrix/js/crm/` plus the page URL itself, about 1.1 MB, all minified. The page's inline scripts (the composite loader ran them as one 1.0 MB anonymous block) were also read for the component setup code (§2.0).
**Redaction:** `sessid` values and other session tokens are removed from everything below. Where code builds a URL with `sessid=`, the value comes at runtime from `BX.bitrix_sessid()`.

### Notation

| Label | Meaning |
|---|---|
| `runAction("x.y.z")` | Bitrix D7 controller call, sent as `POST /bitrix/services/main/ajax.php?action=x.y.z` with the `X-Bitrix-Csrf-Token` header |
| `runComponentAction(c, a)` | `POST /bitrix/services/main/ajax.php?c=<component>&action=<a>&mode=class|ajax` |
| `BX.ajax({url, data:{ACTION:…}})` | older component endpoint (`…/ajax.php`, `…/list.ajax.php`) that dispatches on an `ACTION` (or `ajax_action`) form field |
| `BX.addCustomEvent` / `onCustomEvent` | Bitrix's legacy event bus, kept alongside `BX.Event.EventEmitter` |
| `onLocalStorageSet` | cross-tab bus: `BX.localStorage.set(key, value, ttl)` fires this event in every other tab |

---

## 1. Scripts in scope

| # | File (under `/bitrix/js/crm/` unless noted) | Size | Section |
|---|---|---:|---|
| 0 | inline component setup (run by the composite loader as one anonymous script) | 1.0 MB | §2.0 |
| 1 | `/crm/lead/category/0/` (page itself, inline composite loader) | 2.8 KB | §2.1 |
| 2 | `interface_grid.min.js` | 32.7 KB | §2.2 |
| 3 | `entity-list/panel/dist/panel.bundle.min.js` | 31.4 KB | §2.3 |
| 4 | `entity-list/binder/dist/binder.bundle.min.js` | 3.1 KB | §2.4 |
| 5 | `autorun/dist/autorun.bundle.min.js` | 46.8 KB | §2.5 |
| 6 | `progress_control.min.js` | 67.3 KB | §2.6 |
| 7 | `common.min.js` | 252.4 KB | §2.7 |
| 8 | `crm.min.js` | 22.4 KB | §2.8 |
| 9 | `activity.min.js` | 172.4 KB | §2.9 |
| 10 | `activity_planner.min.js` | 49.2 KB | §2.10 |
| 11 | `activity/todo-notification-skip/…` | 1.5 KB | §2.11 |
| 12 | `activity/todo-notification-skip-menu/…` | 2.1 KB | §2.11 |
| 13 | `activity/todo-ping-settings-menu/…` | 2.0 KB | §2.11 |
| 14 | `visit.min.js` | 24.8 KB | §2.12 |
| 15 | `recorder.min.js` | 7.1 KB | §2.12 |
| 16 | `communication_search.min.js` | 14.6 KB | §2.13 |
| 17 | `disk_uploader.min.js` | 21.2 KB | §2.14 |
| 18 | `partial_entity_editor.min.js` | 20.9 KB | §2.15 |
| 19 | `conversion/dist/conversion.bundle.min.js` | 20.8 KB | §2.16 |
| 20 | `merger/batchmergemanager/dist/manager.bundle.min.js` | 7.4 KB | §2.17 |
| 21 | `mini-card/dist/index.bundle.min.js` | 27.2 KB | §2.18 |
| 22 | `toolbar-component/dist/toolbar-component.bundle.min.js` | 33.6 KB | §2.19 |
| 23 | `router/dist/router.bundle.min.js` | 8.3 KB | §2.20 |
| 24 | `kanban/sort/dist/sort.bundle.min.js` | 3.5 KB | §2.21 |
| 25 | `kanban/restriction/dist/restriction.bundle.min.js` | 1.2 KB | §2.21 |
| 26 | `model/dist/model.bundle.min.js` | 3.1 KB | §2.22 |
| 27 | `stage-model/dist/stage-model.bundle.min.js` | 1.0 KB | §2.22 |
| 28 | `category-model/dist/category-model.bundle.min.js` | 0.6 KB | §2.22 |
| 29 | `stage/permission-checker/dist/permission-checker.bundle.min.js` | 1.5 KB | §2.22 |
| 30 | `filter-dependent-fields/dist/filter-dependent-fields.bundle.min.js` | 1.6 KB | §2.23 |
| 31 | `integration/analytics/dist/analytics.bundle.min.js` | 33.3 KB | §2.24 |
| 32 | `integration/ui/banner-dispatcher/…` | 1.6 KB | §2.25 |
| 33 | `form_loader.min.js` | 5.2 KB | §2.26 |
| 34 | `restriction/bitrix24/dist/index.bundle.min.js` | 0.8 KB | §2.27 |
| 35–44 | `badge`, `dialog`, `message`, `entity-selector`, `client-selector`, `grid/field/clickable-user`, `ai/name-service`, `settings-button-extender`, `tour-manager`, `duplicate-search-onboarding` | ~40 KB total | §2.28 |

**Partly covered (the URLs don't contain `/crm/`):** component template scripts under `/bitrix/components/bitrix/crm.*/templates/.default/script.min.js`. These are `crm.router`, `crm.lead.menu`, `crm.dedupe.autosearch`, `crm.deal_category.panel`, `crm.newentity.counter.panel` and `crm.entity.counter.panel`. All six are now read in full in §9. The grid and filter themselves (`main.ui.grid`, `main.ui.filter`) are also outside `/crm/`. Section 3 still describes their request paths, read from the live functions in the page, because the lead list's data flow depends on them.

---

## 2. Modules

### 2.0 Inline page setup (server-rendered by the `crm.lead.list` component and its child components)

This code creates every object the `/crm/` modules operate on. It runs once the composite loader has inserted `page-area`, in this order:

| Call (in source order) | Config of note |
|---|---|
| `new BX.Main.Filter(...)`, `filterManager.push` | `FILTER_ID/GRID_ID = CRM_LEAD_LIST_V12`, `SETTINGS_URL = /bitrix/components/bitrix/main.ui.filter/settings.ajax.php`, `LAZY_LOAD.CONTROLLER = crm.api.filter.lead.{getList,getField,getFields}` |
| View switcher | `kanban` → `/crm/lead/kanban/category/0/` (inactive). List is the active view |
| `BX.Crm.Component.Router.bindAnchor(...)` | slider anchor rules from the `crm.router` component |
| `BX.UI.StepProcessing.ProcessManager.create` ×2 | `EXPORT_LEAD_CSV` and `EXPORT_LEAD_EXCEL`: `controller:"bitrix:crm.api.export"`, `queue:[{action:"dispatcher"}]`, `params:{ENTITY_TYPE:"LEAD", EXPORT_TYPE:"csv"|"excel", COMPONENT_NAME:"bitrix:crm.lead.list", signedParameters}`, options `EXPORT_ALL_FIELDS`, `EXPORT_PRODUCT_FIELDS` |
| `BX.rest.AppLayout.setPlacement('CRM_LEAD_LIST_MENU', …)` and `initializePlacementByEvent(…, 'onCrmLeadListInterfaceInit')` | REST-app placement in the list menu. Three installed apps: Expenses (`integration.bitrix.info`), Wazzup (`integrations.wazzup24.com`), Maps (`b24maps.app.support.pl`) |
| `BX.Tasks.Component.IframePopup.create` | task popup callbacks → `BX.CrmActivityEditor.onPopupTask{Added,Changed,Deleted}` |
| `BX.CrmActivityEditor.create('CRM_LEAD_LIST_V12_activity_editor', {serviceUrl: crm.activity.editor/ajax.php, …})` | §2.9 |
| `BX.CrmSipManager.getCurrent().setServiceUrl("CRM_LEAD"|"CRM_CONTACT"|"CRM_COMPANY", "/bitrix/components/bitrix/crm.<type>.show/ajax.php?sessid=…")` | click-to-call |
| `BX.CrmLeadStatusManager.infos` / `infosByType.category_0` / `messages` | the 9 lead stages in §2.6 |
| `BX.CrmNewEntityCounterPanel.create("new_entity_counter_panel", {entityTypeId:1, lastEntityId, gridId, serviceUrl:"/bitrix/components/bitrix/crm.newentity.counter.panel/ajax.php?&site=s1&sessid=…", pullTagName:"CRM_TIMELINE_LEAD", pullCommands:{add:"timeline_lead_add", remove:"timeline_lead_remove", restore:"timeline_lead_restore"}})` | **real-time "N new leads" banner** (§3.6) |
| `new BX.Crm.FilterDependentFields().initialize()` | §2.23 |
| `new BX.Bizproc.Automation.RobotButton(...)` | automation (robots) button |
| `BX.loadExt("crm.stage.permission-checker")`, then `BX.CrmProgressControl.create("CRM_LEAD_LIST_V12_PROGRESS_BAR_LEAD_<id>", …)` ×20 | one per visible row, `serviceUrl: /bitrix/components/bitrix/crm.lead.list/list.ajax.php`, `converterId: CRM_LEAD_LIST_V12_1` |
| `new BX.Crm.Grid.Field.ClickableUser(...)` per user cell | `filterFieldId: ASSIGNED_BY_ID | CREATED_BY_ID | MOVED_BY_ID`. Clicking filters the grid by that user |
| `new BX.Main.grid('CRM_LEAD_LIST_V12', {…}, …, '/bitrix/components/bitrix/main.ui.grid/settings.ajax.php', …)`, `gridManager.push` | `SHOW_ACTION_PANEL:true`, `LAZY_LOAD:false`, `ALLOW_VALIDATE:false`, `HANDLE_RESPONSE_ERRORS:true`, `ADVANCED_EDIT_MODE:false`, `ALLOW_PIN_HEADER:true`. User options map `GRID_SET_SORT→setSort`, `GRID_SET_COLUMNS→setColumns`, `GRID_SET_PAGE_SIZE→setPageSize`, … |
| `BX.Crm.Page.initialize()`; `BX.CrmUIGridExtension.create("CRM_LEAD_LIST_V12_MANAGER", …)` | §2.2 |
| `BX.Crm.PartialEditorDialog.registerEntityEditorUrl("LEAD", "/bitrix/components/bitrix/crm.lead.details/ajax.php?sessid=…")` | the legacy `PREPARE_EDITOR_HTML` endpoint for leads (§2.15) |
| `BX.Crm.EntityList.Panel.init({gridId:'CRM_LEAD_LIST_V12', progressBarContainerId:'crm-lead-list-progress-bar-container'})` | §2.3. No `entityTypeId` is passed, so the duplicate-search "aha" observer isn't started |
| `new BX.Crm.SettingsButtonExtender({entityTypeId:1, categoryId:0, pingSettings:{optionName:'todo_ping_settings_lead_c0', currentOffsets:[0,15]}, duplicateSearchAvailable:false, …})`; `DuplicateSearchOnboarding.configure(…, {enabled:false})` | §2.28 |
| `CrmActivityEditor.items[…].addActivityChangeHandler(() => BX.Main.gridManager.reload('CRM_LEAD_LIST_V12'))`; `BX.Crm.Activity.Planner.Manager.setCallback('onAfterActivitySave', reload)` | **the grid reloads after any activity is saved from the list** |
| `BX.Crm.Conversion.Manager.Instance.initializeConverter(lead, {…, params:{id:'CRM_LEAD_LIST_V12_{1,2,3}', serviceUrl:"/bitrix/components/bitrix/crm.lead.show/ajax.php?action=convert&sessid=…"}})` ×3 | per-row conversion (§2.16). Converter 1 offers all 7 schemes and defaults to `DEAL` into deal category 48 |
| `BX.Crm.BatchConversionManager.create("CRM_LEAD_LIST_V12", {serviceUrl:"/bitrix/components/bitrix/crm.lead.list/list.ajax.php?sessid=…", container:"batchConversionWrapper"})` | §2.5 |

**Group-action panel** (in the grid DOM, not in a script): the panel's `data-items` JSON holds the handlers. Each one is `BX.Event.EventEmitter.emit('BX.Crm.EntityList.Panel:<command>', {entityTypeId:1, gridId:'CRM_LEAD_LIST_V12', valueElementId?, categoryId?, mergerUrl?})`. The commands present on this page are `BatchManager:executeDeletion`, `executeSetStage`, `executeSetCategory`, `executeAssigment`, `executeObservers`, `executeConversion`, `executeRefreshAccountingData`, `executeMerge`, `executeSetOpened`, `executeExclusion`, `restartAutomation`, `loadEnumsAndEditSelected`, `CallList:createCallList`, `CallList:createAndStartCallList`, `Sender:addLetter`, `Sender:addItemsToSegment`, `openTaskCreationForm`, `renderUserTagSelector` and `renderUserTagMultipleSelector`. There are also `Grid.editSelectedSave()`, `Grid.editSelectedCancel()` and `Grid.confirmForAll()`. WhatsApp and duplicate search are not offered here.

**Row context menu** (each row's `data-actions`):
- View: `BX.Crm.Page.open('/crm/lead/details/<id>/')`
- Edit: same URL with `?init_mode=edit`
- Copy: `?init_mode=edit&copy=1&st[...]` analytics params
- Delete: `BX.CrmUIGridExtension.processMenuCommand('CRM_LEAD_LIST_V12_MANAGER', remove, {pathToRemove:'/crm/lead/list/?action_CRM_LEAD_LIST_V12=delete&ID=<id>&sessid=…'})`
- Generate: `BX.Crm.Conversion.Manager.Instance.getConverter('CRM_LEAD_LIST_V12_1').convertBySchemeItemId('<1..7>', <id>)`, or "Select from list…" through `createEntitySelector`

### 2.1 Page composite loader (inline script in `/crm/lead/category/0/`)

- **Purpose:** Bitrix "composite" HTML cache. The server returns a cached shell first. This script then fetches the per-user dynamic blocks and swaps them in.
- **Key code:** IIFE that reads `window.frameCacheVars` (`CACHE_MODE: "HTMLCACHE"`, `dynamicBlocks: {title, LkGdQn, header-menu, page-area, chat-bar, aiassistant, …}`).
- **Endpoint:** `GET /crm/lead/category/0/?bxrand=<ts>` with headers `BX-ACTION-TYPE: get_dynamic`, `X-Bitrix-Composite: get_dynamic`, `BX-CACHE-MODE`, `BX-CACHE-BLOCKS: <json of block hashes>`, `BX-REF`. The response goes to `BX.frameCache.onFrameDataReceived()`. This is the `?bxrand=` XHR seen at page load. The `page-area` block holds the lead grid.
- **Events:** fires `onFrameDataRequestFail` when the response is rejected for a bad `BX-RAND` or a bad HTTP status.

### 2.2 `interface_grid.min.js`: CRM grid glue

Defines two classes.

**`BX.CrmInterfaceGridManager`** is the legacy grid helper (older `bxGrid_<id>` grids).
- **Functions:** `reload()`, `reloadGrid(id)`, `applyFilter(id, values)`, `clearFilter(id)`, `openDeletionDialog()`, plus `addEmail` / `addCall` / `addMeeting` / `addTask` / `viewActivity`, which delegate to `BX.CrmActivityEditor` or `BX.Crm.Activity.Planner`.
- **Endpoints:**
  - `POST {serviceUrl=/bitrix/components/bitrix/crm.activity.editor/ajax.php}` with `ACTION=GET_ENTITIES_DEFAULT_COMMUNICATIONS`, `COMMUNICATION_TYPE`, `ENTITY_TYPE`, `ENTITY_IDS`, `GRID_ID`. Used to build a bulk e-mail.
  - Deletion uses `BX.CrmLongRunningProcessDialog` with `action:"DELETE"` against `listServiceUrl`.
- **Listens:** `CrmInterfaceToolbarMenuShow/Close`, `BXInterfaceGridCheckColumn`, `BXInterfaceGridDeleteRow` (only when `enableIterativeDeletion` is set), `BXInterfaceGridAfterReload`, `AFTER_SET_FILTER_FIELDS` / `AFTER_GET_FILTER_FIELDS` on the grid object, and `ON_STATE_CHANGE` on the deletion dialog.
- **Fires:** `BXInterfaceGridManagerReinitialize`, and `CREATED` on the class.
- **On this page:** no instances (`BX.CrmInterfaceGridManager.items` is empty). The page uses the extension below instead.

**`BX.CrmUIGridExtension`** is the active controller for this grid. Its live instance is `CRM_LEAD_LIST_V12_MANAGER`. Settings read from the page:

```json
{ "ownerTypeName": "LEAD", "gridId": "CRM_LEAD_LIST_V12",
  "activityEditorId": "CRM_LEAD_LIST_V12_activity_editor",
  "activityServiceUrl": "/bitrix/components/bitrix/crm.activity.editor/ajax.php?siteID=s1&sessid=…",
  "serviceUrl":         "/bitrix/components/bitrix/crm.lead.list/list.ajax.php?siteID=s1&sessid=…",
  "taskCreateUrl": "/company/personal/user/<uid>/tasks/task/edit/0/?UF_CRM_TASK=#ENTITY_KEYS#&TITLE=CRM%3A&TAGS=crm…",
  "loaderData": "", "destroyPreviousExtension": true }
```

- **Key methods:**
  - `applyAction(action)`: the group-action dispatcher.
    - `edit`: loads `crm.entity-list.panel`, then `loadEnumsGridEditData`, then `grid.editSelected()`.
    - `tasks`: `openTaskCreateForm`.
    - `merge`: `BatchMergeManager`.
    - `delete`: `BatchDeletionManager`.
    - `create_call_list`, `refresh_account`.
    - Anything else goes to `grid.sendSelected()`.
  - `processMenuCommand()`: row context menu (`CREATE_EVENT`, `CREATE_ACTIVITY`, `REMOVE`, `EXCLUDE`).
  - `REMOVE` / `EXCLUDE` show a confirmation, then call `BX.Main.gridManager.reload(gridId, pathToRemove)`. That reloads the grid from the server-rendered action URL.
  - `createCustomEvent()` opens `BX.CDialog` on `/bitrix/components/bitrix/crm.event.add/box.php?FORM_TYPE=LIST&ENTITY_TYPE=…&ENTITY_ID=…`.
  - `initializeRowCountLoader()`: `BX.CrmHtmlLoader` with `action:"GET_ROW_COUNT"`, `params:{GRID_ID}` against `serviceUrl` (`list.ajax.php`). This backs the "show total" link.
  - `BX.CrmUIGridExtension.getCountRow(gridId, {componentName, actionName, data})` is an alternative path that calls `BX.ajax.runComponentAction(componentName, actionName, {mode:"class"})`.
  - `saveEntitiesToSegment()`: `runAction("crm.integration.sender.segment.upload", {segmentId, entityTypeName, entities, gridId})`.
  - `onGridDataRequest()` hooks `Grid::beforeRequest` and, when `loaderData` is set, overrides the grid request URL, method or data. On this page `loaderData` is empty, so the hook isn't registered.
  - Lead-specific: `onLeadEditClick` (capture-phase click on `#grid_edit_button_control`) waits for any stage change still saving before inline edit opens. `onLeadStatusChange` writes the new `STATUS_ID` into the row's edit data. `reloadLeadGrid` waits for `BX.Main.grid:paramsUpdated`, with a 10-second timeout.
  - `scheduleGridReload()`: debounced (1 s) reload of the grid.
- **Listens:** `Grid::updated` (twice: row-count loader reset and lead edit state), `Grid::beforeRequest` (only with `loaderData`), `Grid::noEditedRows`, `BX.Main.grid:paramsUpdated`, `Crm.EntityConverter.Converted`, `Crm.EntityConverter.SingleConverted`, `CrmProgressControlAfterSaveSucces` (lead only), `Crm.PartialEditorDialog.Close`, `onLocalStorageSet`, `SidePanel.Slider:onCloseComplete`, `BX.Crm.BatchDeletionManager:onProcessComplete`.
- **Cross-tab refresh:** `onExternalEvent` reacts to `onLocalStorageSet` keys `onCrmEntityCreate`, `onCrmEntityUpdate`, `onCrmEntityDelete` and `onCrmEntityConvert` when `entityTypeName === "LEAD"`. If the change came from an open slider, the reload waits until that slider closes.

### 2.3 `entity-list/panel`: group-action router (`BX.Crm.EntityList.Panel`)

- **Purpose:** routes the commands from the grid's bulk-action panel to handler classes. Each command is an EventEmitter event `BX.Crm.EntityList.Panel:<name>` with `{gridId, …}`.
- **Exports:** `init({gridId, progressBarContainerId, entityTypeId})`, `dispose`, `setSelectedIdsFilter`, `loadEnumsGridEditData`, `createCallList`, `createCallListAndShowAlertOnErrors`, `getDuplicateSearchProgressContainer`, `ExecuteRestartAutomation`.
- **How dispatch works:** `Router.startListening()` subscribes to one event per registered handler. When an event fires, the router:
  1. Gets the grid from `BX.Main.gridManager.getInstanceById(gridId)`.
  2. Reads the "for all" checkbox and `getRows().getSelectedIds()`.
  3. Applies an optional per-grid ID filter.
  4. Calls `new Handler(payload).execute(grid, ids, forAll)`.

| Event suffix | Handler | Backend path |
|---|---|---|
| `BatchManager:executeDeletion` | `ExecuteDeletion` | `crm.api.autorun.delete.{prepare,process,cancel}` (§2.5) |
| `BatchManager:executeSetStage` | `ExecuteSetStage` | `crm.api.autorun.setstage.*` |
| `BatchManager:executeSetCategory` | `ExecuteSetCategory` | `crm.api.autorun.setcategory.*` |
| `BatchManager:executeSetOpened` | `ExecuteSetOpened` | `crm.api.autorun.setopened.*` |
| `BatchManager:executeSetExport` | `ExecuteSetExport` | `crm.api.autorun.setexport.*` |
| `BatchManager:executeAssigment` | `ExecuteAssigment` | `crm.api.autorun.assign.*` |
| `BatchManager:executeObservers` | `ExecuteObservers` | `crm.api.autorun.observers.*` |
| `BatchManager:executeExclusion` | `ExecuteExclusion` | `crm.api.autorun.exclusion.*` |
| `BatchManager:executeRefreshAccountingData` | `ExecuteRefreshAccountingData` | `crm.api.autorun.refreshaccountingdata.*` |
| `BatchManager:restartAutomation` | `ExecuteRestartAutomation` | `crm.api.autorun.restartAutomation.*` |
| `BatchManager:whatsappMessage` | `ExecuteWhatsappMessage` | lazy-loads `crm.group-actions.messages` (contact and company only) |
| `BatchManager:executeConversion` | `ExecuteConversion` | `list.ajax.php` `PREPARE_BATCH_CONVERSION` / `PROCESS_BATCH_CONVERSION` (§2.5) |
| `BatchManager:executeMerge` | `ExecuteMerge` | `crm.api.entity.mergeBatch` (§2.17) |
| `CallList:createCallList` / `createAndStartCallList` | `CreateCallList` / `CreateAndStartCallList` | `BX.CrmCallListHelper.createCallList`: `crm.activity.planner/ajax.php` `ajax_action=CREATE_CALL_LIST` |
| `CallList:addItemsToCallList` | `AddItemsToCallList` | same file, `ajax_action=ADD_TO_CALL_LIST` |
| `Sender:addItemsToSegment` | `AddItemsToSegment` | `crm.integration.sender.segment.upload` |
| `Sender:addLetter` | `AddLetter` | segment upload, then opens `/marketing/letter/edit/0/?code=#code#&SEGMENTS_INCLUDE[]=#segment_id#` |
| `openTaskCreationForm` | `OpenTaskCreationForm` | opens `taskCreateUrl` in a slider (max 100 bindings) |
| `openDuplicateSearch` | `OpenDuplicateSearch` | lazy-loads `crm.duplicate-search`. Disabled here: `duplicateSearchAvailable:false`, and lead (1) is in `legacyDuplicateSearchEntityTypeIds` |
| `loadEnumsAndEditSelected` | `LoadEnumsAndEditSelected` | `crm.controller.list.userField.getData` (`entityTypeId`, `fieldNames`, `categoryId`) |
| `renderUserTagSelector` / `renderUserTagMultipleSelector` | user pickers | `BX.UI.EntitySelector` (`user` entity) |

- **Listens:** `Grid::updated` (clears the enum cache), `BX.Main.Popup:onShow` (duplicate-search onboarding). A `MutationObserver` watches the grid's group-action dropdown.
- **Emits:** `BX.Crm.EntityList.Panel:onReinitialize`.
- **Extension settings on this page:** `maxBindingsCount:100`, `duplicateSearchAvailable:false`, `sender.availableLetterCodes:[mail, sms, im, call, audio_call]`.

### 2.4 `entity-list/binder` (`BX.Crm.Binder`)

- **Purpose:** links child items to a parent item from a list (the "link existing" flow).
- **Classes:** `Binder` (`bind(selectedIds)`), `EntitySelector` (`BX.UI.EntitySelector.Dialog` with `dynamicLoad`, `notLinkedOnly:true`), `Manager.Instance` (`initializeBinder`, `createRelatedSelector`).
- **Endpoint:** `runAction("crm.controller.item.relation.update", {parentEntityTypeId, parentEntityId, childEntityTypeId, selectedIds})`, then `BX.Main.gridManager.getInstanceById(gridId).reload()`.
- **Events:** dialog `onShow` / `onHide` only.

### 2.5 `autorun`: batch processing engine (`BX.Crm.Autorun`)

- **Purpose:** runs bulk operations in chunks and shows a progress bar above the grid.
- **Classes:**
  - `Processor` (= `BX.AutorunProcessManager`) handles the polling loop.
  - `BatchManager` is the abstract base. Its subclasses are `BatchAssignmentManager`, `BatchDeletionManager`, `BatchSetStageManager`, `BatchSetCategoryManager`, `BatchSetOpenedManager`, `BatchSetExportManager`, `BatchObserversManager`, `BatchExclusionManager`, `BatchRefreshAccountingDataManager`, `BatchRestartAutomationManager`, `BatchWhatsappMessageManager` and `BatchClientUnbindManager`.
  - `BatchConversionManager` (also `BX.Crm.BatchConversionManager`).
  - Supporting classes: `ProcessRegistry`, `ProgressBarRepository`, `SummaryPanel` (= `BX.Crm.ProcessSummaryPanel`), `ProcessPanel`.

- **Protocol for most batch operations:**
  1. `prepare`: `runAction("crm.api.autorun.<op>.prepare", {params:{gridId, entityTypeId, extras, entityIds?}})` returns `{hash}`. Without `entityIds`, the server applies the grid's current filter, which gives "for all".
  2. `process`: `runAction("crm.api.autorun.<op>.process", {params:{hash[, sequence]}})`, repeated every 1 s (`timeout:1e3`) until `status` is `COMPLETED`, `STOPPED` or `ERROR`. Responses carry `processedItems`, `totalItems` and `errors`.
     - In "reliable lifecycle" mode a `sequence` counter is added. Failures are retried up to `maxFailureAttempts`, except for `INVALID_ARGUMENT`, `OPERATION_NOT_FOUND` and `DUPLICATE_SEARCH_*`.
  3. `cancel`: `runAction("crm.api.autorun.<op>.cancel", {params:{hash}})`.
  4. On finish the summary panel shows, and `BX.Main.gridManager.reload(gridId)` runs if any items were processed.
- **Ops seen in the code:** `assign`, `delete`, `exclusion`, `observers`, `refreshaccountingdata`, `restartAutomation`, `setcategory`, `setexport`, `setopened`, `setstage`, `whatsappmessage`, and `crm.api.clienttab.unbind.*`.
- **Batch conversion** uses an older protocol against `serviceUrl` (live value: `/bitrix/components/bitrix/crm.lead.list/list.ajax.php`):
  - `ACTION=PREPARE_BATCH_CONVERSION`, `PARAMS={GRID_ID, CONFIG, ENABLE_CONFIG_CHECK, ENABLE_USER_FIELD_CHECK, IDS|FILTER}`. The response `STATUS` can be `ERROR` or `REQUIRES_SYNCHRONIZATION` (opens `CrmEntityFieldSynchronizationEditor`).
  - Then the `Processor` loops `ACTION=PROCESS_BATCH_CONVERSION`, `PARAMS={GRID_ID, CONFIG}`.
  - Stop sends `ACTION=STOP_BATCH_CONVERSION`.
  - Can ask for a deal category first via `crm.conversion` (§2.16).
- **While running:** `beforeunload` is blocked, the filter is disabled (`main-ui-disable` on `<gridId>_search_container`), and the process is registered in `ProcessRegistry` so only one runs per grid.
- **Fires:** `ON_AUTORUN_PROCESS_STATE_CHANGE`, `BX.Crm.<Op>Manager:onProcessComplete`, `BX.Crm.Autorun.BatchManager:onRunStateChange`, `BX.Crm.BatchConversionManager:onProcessComplete` / `:onStop`, `BX.Crm.ProcessSummaryPanel:onLayout` / `:onClearLayout`.
- **Analytics:** conversion events go through `BX.UI.Analytics.sendData(...)`.

### 2.6 `progress_control.min.js`: stage bar on each row

- **Purpose:** the clickable stage bar in each lead row, plus stage-transition dialogs. There are 20 live instances, one per visible row.
- **Classes:** `BX.CrmProgressControl`, `BX.CrmProgressStep`, `BX.CrmProgressManager`, `BX.CrmLeadStatusManager` (+ Deal/Quote/Invoice/Order/OrderShipment/Item status managers), `BX.CrmLeadTerminationControl`, `BX.CrmProcessTerminationDialog`, `BX.CrmProcessFailureDialog`.
- **Live instance settings (example):** `{entityType:"LEAD", entityId:"612", serviceUrl:"/bitrix/components/bitrix/crm.lead.list/list.ajax.php", currentStepId:"NEW", conversionScheme:{schemeName:"DEAL"}, canConvert:true, lazyLoadFinalTransition:true}`.
- **Endpoints (`_save`):**
  - Leads, deals and other legacy types: `POST serviceUrl` with `ACTION=SAVE_PROGRESS`, `VALUE=<stageId>`, `TYPE=LEAD`, `ID=<id>`, `sessid`.
  - Factory-based (smart-process) types: `runAction(serviceUrl, {entityTypeId, id, fields:{stageId}, entityCompleteAttempt?})`.
  - Response branches:
    - `CHECK_ERRORS`: missing required fields. Opens `BX.Crm.PartialEditorDialog` (§2.15).
    - `ERROR`: rolls the bar back and shows a notification.
    - Success: fires `CrmProgressControlAfterSaveSucces` and syncs other bars for the same entity.
  - Lazy-loads `crm.stage.final-transition` for the won/lost dialog.
- **Lead stages configured on this portal** (from `BX.CrmLeadStatusManager.infos`): `NEW` "New Enquiry" → `UC_PZQT96` "Lead Assign To Sale Person" → `UC_M9DC5L` "Connected" → `UC_WA0OPO` "Interested" → `UC_3RCYX8` "HOT" → `UC_TDEPUN` "Qualified" → `CONVERTED` "Qualified Lead" (success) / `JUNK` "Not Interested" (failure) / `2` "Wrong Contact Detail" (apology). Every stage has `allowMoveToAnyStage:true`.
- **Listens:** `Crm.EntityConverter.Converted`, `Crm.PartialEditorDialog.Close`, `Crm.Stage.DescriptionChanged`, `onLocalStorageSet`, `CrmProcessFailureDialogContentCreated` / `ValueChanged`, `CrmProgressControlBeforeFailureDialogClose`.
- **Fires:** `CrmProgressControlBeforeSave`, `CrmProgressControlAfterSaveSucces` (spelled that way in the code), `CrmProgressControlAfterSaveFailed`, `CrmProcessFailureDialog*`.

### 2.7 `common.min.js`: shared CRM runtime

The largest file, about 70 legacy classes. The ones that matter on the lead list:

| Class | Role | Endpoint / mechanism |
|---|---|---|
| `BX.CrmEntityType` | entity type enum and name/ID helpers (`lead:1, deal:2, contact:3, company:4, quote:7, smartinvoice:31, …`) | none |
| `BX.Crm.Page` | binds SidePanel rules for `/crm/lead/details/N/`, merge, dedupe, automation, permissions and others. Opens detail pages as sliders with `IFRAME=Y&IFRAME_TYPE=SIDE_SLIDER` | none |
| `BX.Crm.EntityEvent` | cross-tab entity bus: `fireCreate`, `fireUpdate`, `fireDelete` call `BX.localStorage.set("onCrmEntityCreate|Update|Delete|Convert|Invalidate", {entityTypeId, entityId, sliderUrl?}, 10)`. `subscribe*` listens on `onLocalStorageSet` | localStorage |
| `BX.CrmLongRunningProcessDialog` | modal step-runner | `runAction("<controller>.<action>")` and `<controller>.cancel`, or `POST serviceUrl {ACTION, PARAMS, INITIAL_OPTIONS}` |
| `BX.CrmLongRunningProcessManager` / `Panel` | wrappers around the dialog | uses `serviceUrl` / `actionName` |
| `BX.CrmEntityConverter` / `BX.CrmLeadConverter` | single-lead conversion | `POST serviceUrl?action=convert&deal=Y&contact=Y…` with `MODE=CONVERT, ENTITY_ID, ENABLE_SYNCHRONIZATION, CONFIG, CONTEXT, ORIGIN_URL`. Handles `REQUIRED_ACTION` `SYNCHRONIZE` / `CORRECT`. On finish fires `Crm.EntityConverter.Converted` and sets localStorage `onCrmEntityConvert` |
| `BX.CrmLeadConversionScheme`, `BX.CrmConversionSchemeSelector`, `BX.CrmEntityFieldSynchronizationEditor` | conversion config UI | none |
| `BX.CrmDupController` and `BX.CrmDup*` (about 15 classes) | duplicate checks in forms | `POST serviceUrl {ACTION:"FIND_DUPLICATES", PARAMS}`. Rebuild uses `REBUILD_DUPLICATE_INDEX` through the long-running dialog |
| `BX.CrmSipManager`, `BX.CrmSipRecipientInfoLoader`, `BX.CrmPreCallDialog` | click-to-call from phone fields | per-type service URLs. Live: `CRM_LEAD → /bitrix/components/bitrix/crm.lead.show/ajax.php`, same pattern for contact and company. Fires `CRM_SIP_MANAGER_MAKE_CALL` |
| `BX.CrmBizprocDispatcher`, `BX.CrmEntityTreeDispatcher` | lazy HTML tabs | `POST serviceUrl {ACTION, ENTITY_TYPE_NAME, ENTITY_ID, PARAMS}` (dataType html) |
| `BX.GridAjaxLoader` | generic HTML fetch into a node | `GET url` |
| `BX.CrmRequisite*Converter`, `BX.CrmRequisitePresetListLoader` | requisites migration | `ACTION=GET_REQUISITE_PRESETS`, `SKIP_CONVERT_REQUISITES`, `CONVERT_REQUISITES`, `SKIP_CONVERT_PS_REQUISITES`, `CONVERT_PS_REQUISITES` |
| `BX.CrmSearchContentManager` | search index rebuild | `REBUILD_SEARCH_CONTENT` (long-running) |
| `BX.Crm.Form` / `AjaxForm` / `ComponentAjax` | form submit helpers | `BX.ajax.submitAjax`, or `runComponentAction(className, actionName, {mode:"class", signedParameters})`. Fire `onBeforeSubmit`, `onAfterSubmit`, `onSubmitCancel`, `BX.Crm.EntityEditorAjax:onSubmit` / `:onSubmitFailure` |
| `BX.CrmLeadMode` | "simple CRM vs leads" mode switch popup | `POST /bitrix/components/bitrix/crm.lead.list/list.ajax.php {ACTION:"CHECK_ACTIVE_LEAD"}`, `POST /bitrix/tools/crm_lead_mode.php`, `POST ajaxPath {action:"changeCrmType"|"popupClose"}`. Bulk-converts open leads (`=STATUS_SEMANTIC_ID:"P"`) through `BatchConversionManager` |
| `BX.CrmUserSearchPopup`, `BX.CrmSelector`, `BX.CrmMultiFieldViewer`, `BX.CrmNotifier`, `BX.CrmSubscriber`, `BX.InterfaceFilterFieldInfoProvider` | UI helpers | none (the info provider fires `InterfaceFilterFieldInfoProviderCreate`) |

- **Other listeners:** `AFTER_GET_FILTER_FIELDS` / `AFTER_SET_FILTER_FIELDS`, `BX.Main.Filter:customEntityFocus` / `Blur`, `BX.CrmEntitySelector:select`, `onEntityDetailsTabShow`, `onAjaxInsertToNode`, the `CrmDupController*` and `CrmRequisite*` family, `ON_LONG_RUNNING_PROCESS_COMPLETE`, `ON_STATE_CHANGE`, `BX.Crm.BatchConversionManager:onProcessComplete` / `:onStop`.
- **Run at load:** `BX.ready(() => BX.Crm.Page.initialize())`.

### 2.8 `crm.min.js`: legacy entity picker (`CRM` / `obCrm[...]`)

- **Purpose:** the old popup that lets you choose a lead, contact, company, deal or quote.
- **Endpoint:** `POST /bitrix/components/bitrix/crm.<entity>.list/list.ajax.php` with `MODE=SEARCH`, `VALUE=[ids|text]`, `MULTI`, `OPTIONS` (`REQUIRE_REQUISITE_DATA`, …). Can be overridden by `PopupCustomSearchHandler`.
- **Fires:** `onCrmSelectorInit`, `onCrmSelectedItem`, `onCrmUnSelectedItem`.
- **DOM events:** `click`, `keyup` (search box, with a 3-second "waiting" indicator).

### 2.9 `activity.min.js`: activity editor (`BX.CrmActivityEditor` and about 25 classes)

- **Purpose:** create, view, complete, postpone and delete calls, meetings, e-mails and tasks from the list. The live instance is `CRM_LEAD_LIST_V12_activity_editor`.
- **Endpoint:** one `serviceUrl`: `/bitrix/components/bitrix/crm.activity.editor/ajax.php?siteID=s1&sessid=…`. It dispatches on `ACTION`:
  - Activity state: `COMPLETE`, `SET_PRIORITY`, `POSTPONE`, `DELETE`
  - Reads: `GET_ACTIVITY`, `GET_ACTIVITIES`, `GET_ACTIVITY_VIEW_DATA`, `GET_TASK`, `GET_WEBDAV_ELEMENT_INFO`
  - Communications: `GET_COMMUNICATION_HTML`, `GET_ACTIVITY_COMMUNICATIONS`, `GET_ACTIVITY_COMMUNICATIONS_PAGE`
  - Saves and e-mail: `SAVE_ACTIVITY`, `SAVE_EMAIL`, `SAVE_WAIT`, `PREPARE_MAIL_TEMPLATE`
- **Listens:** `BXInterfaceGridAfterReload`, `CrmBeforeEventPageReload`, `CrmActivityEditorFlvPlayerLoaded`.
- **Fires:** `toolbarBuildUp`, `release`, `CrmActivityEditorFlvPlayerLoaded`.
- **Hand-off:** calls and meetings go to `BX.Crm.Activity.Planner` when it is present.

### 2.10 `activity_planner.min.js` (`BX.Crm.Activity.Planner`, `BX.CrmCallListHelper`)

- **Purpose:** slider and popup for planning a call or meeting, plus call-list helpers.
- **Endpoints:**
  - `POST /bitrix/components/bitrix/crm.activity.planner/ajax.php?site_id=s1` with `ajax_action=ACTIVITY_SAVE`, `PLANNER_UPDATE`, `get_destination_data`, `CREATE_CALL_LIST` (`ENTITY_TYPE`, `ENTITY_IDS`, `GRID_ID`, `CREATE_ACTIVITY`), `ADD_TO_CALL_LIST` (`CALL_LIST_ID`, `ENTITY_IDS`, `GRID_ID`). HTML popups load from the same file.
  - Also uses `/bitrix/components/bitrix/crm.activity.planner/slider.php` and `/bitrix/components/bitrix/crm.activity.editor/ajax.php`.
- **Listens:** `SidePanel.Slider:onMessage`, `onAfterActivitySave`, `onDateChange`, `onExpandTimeline`.
- **Fires:** `onActivityEditorClose`, `onAfterActivitySave`. Sets localStorage `onCrmCallListUpdate`.

### 2.11 To-do notification helpers (`activity/todo-*`)

- **`todo-notification-skip`:**
  - **Endpoint:** `runAction("crm.activity.todo.skipEntityDetailsNotification", …)`. Mirrors the choice to other tabs through localStorage `BX.Crm.onCrmEntityTodoNotificationSkip`.
  - **Listens:** `onLocalStorageSet`, `BX.Crm.Activity.TodoNotification:SetSkipPeriod`.
  - **Emits:** the same `SetSkipPeriod` event.
- **`todo-notification-skip-menu`:** menu UI only, no network calls.
- **`todo-ping-settings-menu`:** saves reminder offsets through `BX.userOptions.save("crm", <optionName>, "offsets", "…")`, which posts to the user-options endpoint.

### 2.12 `visit.min.js`, `recorder.min.js`

- **`visit`** (`BX.CrmActivityVisit`): in-person visit recording.
  - **Endpoint:** `POST /bitrix/components/bitrix/crm.activity.visit/ajax.php?site_id=s1` with `ajax_action=EDIT`, `GET_CARD`, `LOAD_SELECTOR`. Consent is saved with `BX.userOptions.save("crm.activity.visit","consent","timestamp",…)`.
  - **Listens:** `onLocalStorageSet`, recorder `deviceReady` / `deviceFailure`.
- **`recorder`** (`BX.CrmRecorder`): microphone capture and SVG level meter. No network calls. Listens to the recorder's `stop`.

### 2.13 `communication_search.min.js` (`BX.CrmCommunicationSearch*`)

- **Purpose:** autocomplete for phone and e-mail recipients in activity forms.
- **Endpoint:** `POST <serviceUrl>` (the activity-editor `ajax.php`) with `ACTION=SEARCH_COMMUNICATIONS` or `ACTION=GET_ENTITY_COMMUNICATIONS`.
- **DOM events:** `keyup`.

### 2.14 `disk_uploader.min.js` (`BX.CrmDiskUploader`)

- **Purpose:** file attachments for activities and e-mail, stored in Bitrix Disk.
- **Endpoints:** `/bitrix/tools/disk/uf.php?action=uploadfile`, `/bitrix/tools/disk/uf.php?action=selectFile`.
- **Listens (uploader agent):** `onUploadStart`, `onUploadProgress`, `onUploadDone`, `onUploadError`, `onError`, `onFileIsInited`, `onFileinputIsReinited`, and `BX.DiskFileDialog` `inited`.
- **Emits:** `addItem`, `removeItem`.

### 2.15 `partial_entity_editor.min.js` (`BX.Crm.PartialEditorDialog`, `BX.Crm.QuickFormPartialEditorDialog`)

- **Purpose:** a popup editor showing only specific fields. Used when a stage change or conversion needs required fields filled in.
- **Endpoints:**
  - Controller mode (factory types): `runAction("crm.api.item.getEditor", {entityTypeId, id, stageId, guid, configId, categoryId?, viewMode?, params:{forceDefaultConfig:"Y", requiredFields, …}})` returns `{html}`.
  - Legacy mode (leads): `BX.ajax.post(entityEditorUrls[entityTypeName], {ACTION:"PREPARE_EDITOR_HTML", ACTION_ENTITY_TYPE_NAME, ACTION_ENTITY_ID, GUID, FIELDS, CONTEXT, TITLE, FORCE_DEFAULT_CONFIG:"Y", IS_EMBEDDED:"Y", …})`. Register the URL with `registerEntityEditorUrl(type, url)`.
- **Listens:** `BX.Crm.EntityEditor:onInit`, `onCrmEntityUpdate`, `onCrmEntityUpdateError`, `onCrmEntityCreate`, `onCrmEntityCreateError`, `BX.Crm.EntityEditor:onFailedValidation`, `BX.Crm.EntityEditorAjax:onSubmitFailure`, `onAjaxFailure`.
- **Fires:** `Crm.PartialEditorDialog.Close` (`{entityTypeName, entityId, isCancelled, stageId}`), `Crm.PartialEditorDialog.Error`, `Crm.QuickFormPartialEditorDialog.Close`.

### 2.16 `conversion` (`BX.Crm.Conversion`)

- **Purpose:** the newer conversion API (lead → deal/contact/company), with deal category selection.
- **Classes:** `Converter`, `Config`, `ConfigItem`, `Scheme`, `SchemeItem`, `SchemeSelector`, `CategoryRepository`, `CategorySelector`, `EntitySelector`, `Manager.Instance`.
- **Endpoints:**
  - `runAction("crm.conversion.getDstCategoryList", …)` loads target deal pipelines.
  - Conversion: `POST <converter serviceUrl>` with `MODE=CONVERT, ENTITY_ID, ENABLE_SYNCHRONIZATION, ENABLE_REDIRECT_TO_SHOW, CONFIG, CONTEXT, ORIGIN_URL, ANALYTICS`.
- **Listens:** `Crm.PartialEditorDialog.Close`, selector `Item:onSelect` / `onHide`.
- **Fires:** `Crm.EntityConverter.Converted` (legacy bus) and `Crm.EntityConverter.SingleConverted` (EventEmitter). The grid reloads on both.

### 2.17 `merger/batchmergemanager` (`BX.Crm.BatchMergeManager`)

- **Purpose:** merges two or more selected leads.
- **Endpoint:** `runAction("crm.api.entity.mergeBatch", {params:{entityTypeId, entityIds, extras, checkClosedFields:"Y", closedFieldsConfirmed}})`. Responses:
  - `status=success, STATUS=CLOSED_FIELDS`: asks for confirmation and retries.
  - `STATUS=CONFLICT`: opens the manual merger slider `/crm/lead/merge/?externalContextId=…&id[]=…`.
- **Listens:** `onLocalStorageSet` (result from the merger slider), `SidePanel.Slider:onCloseComplete`.
- **Fires:** `BX.Crm.BatchMergeManager:onComplete`, then reloads the grid.

### 2.18 `mini-card` (`BX.Crm.MiniCard*`)

- **Purpose:** hover card for CRM items (a Vue component). Cached per `entityTypeId_entityId` in a `MemoryCache`.
- **Endpoints:** `runAction("crm.item.minicard.get", {entityTypeId, entityId})` and `runAction("crm.item.minicard.getActivityEditor", …)`.
- **SIP setup:** registers SIP service URLs `crm.lead.show/ajax.php`, `crm.contact.show/ajax.php`, `crm.company.show/ajax.php` on `BX.CrmSipManager`.
- **Events:** `mouseenter` / `mouseleave` with show/hide timers, popup `onShow` / `onClose`, and internal `GLOBAL_ON_CLOSE_MAIN_POPUP` / `*_CHILD_POPUP` events.

### 2.19 `toolbar-component` (`BX.Crm.ToolbarComponent`, `NavigationBar`)

- **Purpose:** the page toolbar (category/pipeline menu, settings menu, communication button, automation guide).
- **Endpoint:** `runAction("crm.controller.category.list", {entityTypeId, isCategoryMenu:true})` rebuilds the category menu.
- **Real-time:** `PULL.subscribe({moduleId:"crm", command:"CRM_CATEGORIES_UPDATED"})` and `PULL.extendWatch("CRM_CATEGORIES_UPDATED")`. This is a server push over the Pull websocket (`wss://rtc-v2-us1.bitrix24.com/subws2/`).
- **Listens:** `BX.Crm.MessageSender.ReceiverRepository:OnReceiversChanged` / `:OnCommunicationHeaderChanged`, and menu `onBeforeShow` / `onShow` / `onAfterClose` / `onDestroy` / `onBeforeAdjustPosition`.
- **Emits** (namespace `BX.Crm.ToolbarComponent`): `TYPE_UPDATED`, `CATEGORIES_UPDATED`, `AUTOMATED_SOLUTION_UPDATED`.

### 2.20 `router` (`BX.Crm.Router`)

- **Purpose:** builds URLs and opens sliders for CRM types, categories, documents and AI pages. No AJAX calls.
- **URLs it builds:**
  - Entity details: `/crm/{lead,deal,contact,company}/details/#entityId#/`
  - Lists and pages: `/crm/deal/kanban/category/N/`, `/crm/messagesender/connections/`, `/crm/copilot-call-assessment/…`, `/crm/ai-report-drawer/N/`, `/crm/repeat-sale-segment/details/N/`
  - Document sliders: `/bitrix/components/bitrix/crm.document.view/slider.php?documentId=`, `crm.signdocument.view/slider.php`, `/sign/doc/0/…`
- **Tracks:** the current list view per entity (`KANBAN` / `LIST` / `ACTIVITY`).

### 2.21 `kanban/sort`, `kanban/restriction`

These are loaded on the list page but are only used by the Kanban view.

- **`BX.CRM.Kanban.Sort`:** `Type {BY_ID, BY_LAST_ACTIVITY_TIME}`, `Settings`, `SettingsController` (calls `grid.setCurrentSortType(t)` then `grid.reload()`), `Sorter` (client-side ordering of Kanban items).
- **`BX.CRM.Kanban.Restriction`:** feature flags `isUniversalActivityScenarioEnabled` and `isLastActivityEnabled`.
- **Network:** none directly.

### 2.22 Models: `model`, `stage-model`, `category-model`, `stage/permission-checker`

- **`BX.Crm.Model`:** base class. Maps `load` / `save` / `delete` onto `runAction("crm.api.<model>.{get,add,update,delete}")` with `analyticsLabel=crmModel<Name><action>`.
- **`BX.Crm.Models.StageModel`** (model `stage`) and **`CategoryModel`** (model `category`, adds `entityTypeId`). The resulting endpoints are `crm.api.stage.*` and `crm.api.category.*`.
- **`BX.Crm.Stage.PermissionChecker`:** client-side check of `stagesToMove` / `allowMoveToAnyStage`. Shows a notification when a move isn't allowed. No network calls.

### 2.23 `filter-dependent-fields` (`BX.Crm.FilterDependentFields`)

- **Purpose:** filter tweak. If any `ACTIVITY_FASTSEARCH_*` field is set, it forces `ACTIVITY_FASTSEARCH_CREATED = "365"` and calls `filterApi.setFields(...)` before the filter applies.
- **Listens:** `BX.Main.Filter:beforeApply`.

### 2.24 `integration/analytics` (`BX.Crm.Integration.Analytics`)

- **Purpose:** builds analytics events (`Builder.Entity.*Event`, `Dictionary` constants: `tool`, `category`, `event`, `c_section`, `c_sub_section`, `c_element`, `p1`–`p5`, `status`).
- **Endpoints:**
  - Most events: `BX.UI.Analytics.sendData(...)` (the `ui.analytics` module).
  - "Entity complete" events: `EntityCompleteRelay.send()` calls `runAction("crm.controller.analytics.recordEntityComplete", {eventData})`.
  - Both only send when `ui.analytics` has `collectData=true`.

### 2.25 `integration/ui/banner-dispatcher`

Queues and paces promo/onboarding banners (`BX.Crm.Integration.UI.BannerDispatcher`). No network calls of its own.

### 2.26 `form_loader.min.js` (`window.Bitrix24FormLoader`)

- **Purpose:** compatibility loader for embedded Bitrix24 CRM web forms (old `b24form` embed codes).
- **Endpoint:** `GET <origin>/bitrix/services/main/ajax.php?action=crm.site.form.get&id=…&sec=…&telemetry_sign=…&loaderOnly=y` (CORS `fetch`). The result is cached in `sessionStorage["b24:form:compatible:loaders"]`.
- **Listens:** `window` event `b24:form:init:before`.

### 2.27 `restriction/bitrix24` (`BX.Crm.Restriction.Bitrix24`)

- Reads `crm.restriction.bitrix24` extension settings. `getHandler(entityId)` returns a click handler that either `eval`s the server-supplied `infoHelperScript` or calls `top.BX.UI.InfoHelper.show(id)` (tariff-limit popups).

### 2.28 Small UI modules

| Module | Purpose | Network / events |
|---|---|---|
| `badge` (`BX.Crm.Badge`) | hover hint on row badges (moves the row `title` out of the way while the hint shows) | DOM `mouseover` / `mouseleave` |
| `dialog` (`BX.Crm.ConfirmationDialog`, `NotificationDialog`, `DialogButtonType`) | promise-based confirm dialogs used by grid delete/exclude | none |
| `message` (`BX.CrmMessageHelper`) | number declension helper | none |
| `entity-selector` (`BX.Crm.EntitySelectorEx`) | re-exports `BX.UI.EntitySelector` Dialog / Item / TagSelector | none |
| `client-selector` (`BX.Crm.ClientSelector`) | client picker with provider icons `/bitrix/images/crm/entity_provider_icons/<x>.svg` | none |
| `grid/field/clickable-user` (`BX.Crm.Grid.Field`) | user-name cells that open a profile | none |
| `ai/name-service` (`BX.Crm.AI.NameService`) | returns the localized "CoPilot" name | none |
| `settings-button-extender` (`BX.Crm.SettingsButtonExtender`) | adds items to the toolbar settings menu | menu `onShow` |
| `tour-manager` (`BX.Crm.TourManager`) | queues UI tours | none |
| `duplicate-search-onboarding` (`BX.Crm.DuplicateSearchOnboarding`) | "aha" tour for duplicate search | `Step:onShow`, `UI.Tour.Guide:onFinish` |

---

## 3. Data flow: how the lead list fetches, filters and renders

The grid is **server-rendered HTML**: no JSON list API is involved. Every list change asks the same page URL for a fresh HTML fragment and swaps the table parts in. The grid and filter run on `main.ui.grid` and `main.ui.filter`, configured by the `crm.lead.list` component. The CRM JS in §2 hooks into their events.

### 3.1 Initial load

```
Browser ──GET /crm/lead/category/0/──► composite HTML shell (cached)
        ──GET /crm/lead/category/0/?bxrand=<ts>   [BX-ACTION-TYPE: get_dynamic,
             BX-CACHE-BLOCKS: {"page-area": "...", ...}]──► dynamic blocks
        BX.frameCache inserts "page-area" (toolbar, filter, grid HTML with the first 20 rows
        already rendered server-side), then runs its inline scripts as one block (§2.0):
          new BX.Main.Filter(...)                          filter CRM_LEAD_LIST_V12
          export processes, REST placement, activity editor, SIP URLs, lead stage list
          BX.CrmNewEntityCounterPanel.create(...)          Pull watch on CRM_TIMELINE_LEAD
          BX.CrmProgressControl.create(...) ×20            one stage bar per row
          new BX.Main.grid('CRM_LEAD_LIST_V12', ...)       baseUrl=/crm/lead/category/0/
          BX.Crm.Page.initialize()                         slider rules for /crm/lead/details/N/
          BX.CrmUIGridExtension.create("CRM_LEAD_LIST_V12_MANAGER", {serviceUrl: list.ajax.php})
          BX.Crm.EntityList.Panel.init({gridId, progressBarContainerId})
          activity-change and planner callbacks → gridManager.reload
          BX.Crm.Conversion.Manager...initializeConverter ×3; BX.Crm.BatchConversionManager.create
```

No JSON list request is made on load: rows come in the composite HTML. Grid flags from the inline config: `LAZY_LOAD:false`, `SHOW_ACTION_PANEL:true`, `ALLOW_PIN_HEADER:true`, `ALLOW_VALIDATE:false`, `HANDLE_RESPONSE_ERRORS:true`, `ADVANCED_EDIT_MODE:false`. 20 rows are rendered.

### 3.2 The single grid request path (`BX.Grid.Data.request`)

Every grid refresh (reload, filter, sort, page, "more", inline edit, group action) goes through this function. Read from the live page:

1. Builds `{gridId, url, method, data}` and fires **`Grid::beforeRequest`**. Listeners can rewrite the URL, method or data, or set `cancelRequest`. `BX.CrmUIGridExtension.onGridDataRequest` uses this hook only when `loaderData` is set, which it isn't here.
2. URL = the explicit URL, or `grid.baseUrl` (`/crm/lead/category/0/`), plus:
   - `sessid=<BX.bitrix_sessid()>&internal=true&grid_id=CRM_LEAD_LIST_V12`
   - `apply_filter=Y` (filter apply only) and `clear_nav=Y` (resets the page)
   - `grid_action=showpage | sort | pagination | more | edit | validate | …`
3. `BX.ajax({url: BX.Grid.Utils.ajaxUrl(url, ajaxId), method, data: FormData, dataType:"html", headers: [X-Ajax-Grid-UID: <ajaxId>, X-Ajax-Grid-Req: {"action": "<grid_action>"}]})`.
4. On the response it parses the HTML, finds `#CRM_LEAD_LIST_V12` and hands it to the caller. With `HANDLE_RESPONSE_ERRORS` it first tries `JSON.parse` for a `{messages:[…]}` error payload.

`grid.reloadTable(method, data)` then updates the container, settings window, head rows, body rows, foot rows, pagination, "more" button, total counter and group-action panel. It re-binds row events and fires **`Grid::updated`**.

### 3.3 Filtering

```
user edits filter / search box
  └─ BX.Main.Filter.applyFilter()
       ├─ fires  BX.Main.Filter:beforeApply  [filterId, {action:"apply"|"clear"}, filter, promise]
       │     └─ BX.Crm.FilterDependentFields may inject ACTIVITY_FASTSEARCH_CREATED="365"
       ├─ updatePreset() → saveOptions() → backend("setFilter"…)
       │     = runComponentAction("bitrix:main.ui.filter", <action>, {mode:"ajax",
       │         data:{params:{FILTER_ID, GRID_ID, action:"SET_FILTER", apply_filter, save:"Y", …},
       │               data:{fields:{…filter values…}, rows:"TITLE,ASSIGNED_BY_ID,…",
       │                     preset_id:"tmp_filter"|…, additional:{…}}}})
       │     → the filter values are stored server-side in user options
       ├─ grid.reloadTable("POST", {apply_filter:"Y", clear_nav:"Y"})   → §3.2
       │     → the server re-renders rows using the stored filter
       └─ fires  BX.Main.Filter:apply
```

- The filter values are **not** in the grid request. They are saved first through the `main.ui.filter` component action, and the list component reads them back from user options when it renders.
- Field definitions load lazily through the CRM filter controller, using live `LAZY_LOAD.CONTROLLER`:
  - `runAction("crm.api.filter.lead.getlist", …)`: all available fields
  - `runAction("crm.api.filter.lead.getfield", …)`: a single field
  - `runAction("crm.api.filter.lead.getfields", {filterId, ids, componentName, signedParameters})`: specific fields
- The live filter has 13 fields: `TITLE`, `ASSIGNED_BY_ID`, `OPPORTUNITY`, `DATE_CREATE`, `STATUS_SEMANTIC_ID`, `CREATED_BY_ID`, `MODIFY_BY_ID`, `MOVED_BY_ID`, `ACTIVITY_COUNTER`, `ACTIVITY_FASTSEARCH_CREATED`, `WEBFORM_ID`, `TRACKING_SOURCE_ID`, `TRACKING_CHANNEL_CODE`.
- Live presets: `default_filter`, `filter_closed`, `filter_in_work` (current), `filter_my`, `tmp_filter`. Filter settings use `/bitrix/components/bitrix/main.ui.filter/settings.ajax.php`.
- While an autorun batch is running, the filter is locked (§2.5).

### 3.4 Sorting, paging, "show more", totals

- **Sort:**
  1. `grid.getUserOptions().setSort(by, order)` saves `GRID_SET_SORT` to the grid user options.
  2. `request(sort_url, …, "sort")`.
  3. The head and body rows are replaced, then `BX.Main.grid:sort` and `Grid::updated` fire.
- **Pagination:** `request(<page link>, …, "pagination")`, replacing body rows and pagination.
- **More:** `request(<more link>, …, "more")`, appending rows with `appendBodyRows`.
- **Total row count:** loaded on demand by `BX.CrmHtmlLoader` against `list.ajax.php` with `ACTION=GET_ROW_COUNT, PARAMS={GRID_ID}` (or `getCountRow` → `runComponentAction`). It resets after every `Grid::updated`.

### 3.5 Rendering-related writes from the list

| User action | Path |
|---|---|
| Click a stage on a row | `BX.CrmProgressControl._save` → `POST list.ajax.php {ACTION:"SAVE_PROGRESS", VALUE, TYPE:"LEAD", ID}`. If required fields are missing: `CHECK_ERRORS` → `PartialEditorDialog` (`PREPARE_EDITOR_HTML`). On success: `CrmProgressControlAfterSaveSucces` → `CrmUIGridExtension.onLeadStatusChange` updates the row's edit data |
| Inline edit, then save | Panel `loadEnumsAndEditSelected` first loads enum user fields through `crm.controller.list.userField.getData`, then calls `grid.editSelected()`. Save is `grid.editSelectedSave()`. Here `ALLOW_VALIDATE` is false and `HANDLE_RESPONSE_ERRORS` is true, so it sends one `request("", "POST", {FIELDS:{<id>:{…}}, <actionKey>:"edit"})` to the grid `baseUrl`. If the reply parses as JSON with `messages`, those errors are shown and edit mode reopens. Otherwise the HTML replaces the table |
| Group action (assign, set stage, delete, …) | Panel event → Router → `BatchXxxManager` → `crm.api.autorun.<op>.prepare` / `.process` (polled every 1 s) / `.cancel` → grid reload |
| Convert | Per row (menu "Generate", or a click on the success stage): `BX.Crm.Conversion.Manager.Instance.getConverter('CRM_LEAD_LIST_V12_1').convertBySchemeItemId(n, id)` → `POST /bitrix/components/bitrix/crm.lead.show/ajax.php?action=convert` with `MODE=CONVERT`. Batch: `list.ajax.php` `PREPARE_BATCH_CONVERSION` / `PROCESS_BATCH_CONVERSION` |
| Merge | `crm.api.entity.mergeBatch`, or the `/crm/lead/merge/` slider on conflict |
| Row menu Delete | confirm, then `BX.Main.gridManager.reload(gridId, '/crm/lead/list/?action_CRM_LEAD_LIST_V12=delete&ID=<id>&sessid=…')`. This is a grid request (§3.2) to that URL, and the server deletes and re-renders |
| Export CSV / Excel | `BX.UI.StepProcessing` process `EXPORT_LEAD_CSV` / `EXPORT_LEAD_EXCEL`, controller `bitrix:crm.api.export`, action `dispatcher`, signed component params, repeated steps until done |
| Any activity saved from the list | `addActivityChangeHandler` / Planner `onAfterActivitySave` → `BX.Main.gridManager.reload('CRM_LEAD_LIST_V12')` |
| Open a lead | `BX.Crm.Page` intercepts `/crm/lead/details/N/` and opens it in a SidePanel slider (`IFRAME=Y&IFRAME_TYPE=SIDE_SLIDER`) |

### 3.6 Keeping the list fresh

- **Same tab / slider:** the detail slider calls `BX.Crm.EntityEvent.fire*`, which writes `BX.localStorage.set("onCrmEntityUpdate", {...}, 10)`. The `onLocalStorageSet` listener in `CrmUIGridExtension.onExternalEvent` handles it:
  - For an update made in an open slider, the reload waits until `SidePanel.Slider:onCloseComplete`.
  - Otherwise `scheduleGridReload()` runs, with a 1-second debounce.
- **Other tabs:** the same localStorage events arrive there too, so open lists in other tabs reload.
- **Conversion:** `Crm.EntityConverter.Converted` / `SingleConverted` → `BX.Main.gridManager.reload`.
- **Server push (Pull):** there are two subscriptions on this page.
  1. **`BX.CrmNewEntityCounterPanel`** (component `crm.newentity.counter.panel`, configured inline in §2.0) handles new leads created by anyone:
     - It listens on `onPullEvent-crm` and watches tag `CRM_TIMELINE_LEAD`.
     - On `timeline_lead_add` or `timeline_lead_remove` it waits 60 s (debounced), then calls `POST /bitrix/components/bitrix/crm.newentity.counter.panel/ajax.php?action=GET_NEW_ENTITY_IDS` with `{ACTION:"GET_NEW_ENTITY_IDS", LAST_ENTITY_ID, ENTITY_TYPE_ID:1, CATEGORY_ID}`.
     - It then shows a "N new" banner (`DATA.NEW_ENTITY_COUNT`). **Clicking the banner** calls `BX.Main.gridManager.reload('CRM_LEAD_LIST_V12')`. The counter resets after any grid reload.
     - So new leads are announced live, but the rows don't refresh until the user clicks.
  2. `toolbar-component` handles `crm` / `CRM_CATEGORIES_UPDATED`, which only rebuilds the category menu.

  Edits or stage changes made by **other users** to leads already on screen don't come through Pull. They appear after the next reload.

---

## 4. REST / AJAX endpoints referenced by the CRM JS

**Live** = the value was read from the running page. **Code** = the endpoint appears only in the source.

### 4.1 D7 controller actions (`/bitrix/services/main/ajax.php?action=…`)

| Action | Called from | Purpose | Source |
|---|---|---|---|
| `crm.activity.todo.add`, `crm.controller.item.recentlyused.getlist`, `tasks.v2.Task.add`, `tasks.v2.Task.CRM.Item.list`, `ui.entityselector.load` | cards opened from the list (lead/deal card, task card) | to-do create, recent clients, task create with CRM binding, user/entity pickers | **Observed** (§10) |
| `crm.counter.list` | `crm.entity.counter.panel` (§9.5) | refresh counters marked stale | **Observed** on the deal kanban (§10.3) |
| `crm.api.filter.lead.getfields` | `main.ui.filter.fetchFields` through `LAZY_LOAD.CONTROLLER.getFields` | load filter field definitions by ID | Live (call site read) |
| `crm.api.filter.lead.getlist`, `crm.api.filter.lead.getfield` | configured in `LAZY_LOAD.CONTROLLER` | full field list / one field | Live config, call site not observed (the `getLazyLoadFields` / `getLazyLoadField` paths read `GET_LIST` / `GET_FIELD`, which aren't set here) |
| `crm.api.autorun.{assign,delete,exclusion,observers,refreshaccountingdata,restartAutomation,setcategory,setexport,setopened,setstage,whatsappmessage}.{prepare,process,cancel}` | autorun | batch group actions | Code |
| `crm.api.clienttab.unbind.{prepare,process,cancel}` | autorun | unbind clients in bulk | Code |
| `crm.api.entity.mergeBatch` | batchmergemanager | merge selected items | Code |
| `crm.api.item.getEditor` | partial_entity_editor | editor HTML for factory-based types | Code |
| `crm.api.<model>.{get,add,update,delete}` (`stage`, `category`) | model, stage-model, category-model | CRUD for stages and categories | Code |
| `crm.controller.list.userField.getData` | entity-list/panel | enum values for inline edit | Code |
| `crm.controller.item.relation.update` | entity-list/binder | link child items to a parent | Code |
| `crm.controller.category.list` | toolbar-component | pipeline/category menu | Code |
| `crm.controller.analytics.recordEntityComplete` | integration/analytics | "won/complete" analytics | Code |
| `crm.integration.sender.segment.upload` | interface_grid, entity-list/panel | push the selection to a marketing segment | Code |
| `crm.conversion.getDstCategoryList` | conversion | target deal pipelines | Code |
| `crm.item.minicard.get` / `crm.item.minicard.getActivityEditor` | mini-card | hover card data | Code |
| `crm.activity.todo.skipEntityDetailsNotification` | todo-notification-skip | to-do reminder opt-out | Code |
| `crm.site.form.get` (GET, CORS) | form_loader | embedded web-form loader | Code |
| `<controller>.<action>`, `<controller>.cancel` | CrmLongRunningProcessDialog | generic step runner | Code |
| `<serviceUrl>` with `{entityTypeId,id,fields:{stageId}}` | progress_control (factory types) | stage change for smart processes | Code |

### 4.2 Component actions (`/bitrix/services/main/ajax.php?c=…&action=…`)

| Component | Action | Called from | Purpose |
|---|---|---|---|
| `bitrix:main.ui.filter` | `setFilter` / `setFilterArray` / … (through `backend()`) | filter apply/save | store filter state server-side (Live) |
| `bitrix:crm.api.export` | `dispatcher` (repeated `BX.UI.StepProcessing` steps, `signedParameters`, `INITIAL_OPTIONS[EXPORT_ALL_FIELDS|EXPORT_PRODUCT_FIELDS]`) | toolbar export CSV/Excel | lead export (inline config) |
| `<componentName>` from settings | `<actionName>` | `CrmUIGridExtension.getCountRow` | row count (Code) |
| `<className>` | `<actionName>` (`mode:"class"`) | `BX.Crm.ComponentAjax` | entity-editor form submit (Code) |

### 4.3 Legacy component endpoints (`ACTION` / `ajax_action` dispatch)

| Endpoint | Actions / modes | Called from |
|---|---|---|
| `/crm/lead/category/0/` (grid `baseUrl`), `?internal=true&grid_id=CRM_LEAD_LIST_V12&grid_action=…&sessid=…` | `showpage`, `sort`, `pagination`, `more`, `edit`, `validate`, `delete`, plus `apply_filter=Y`, `clear_nav=Y` | `main.ui.grid` (Live). **Observed** `showpage` as GET + `bxajaxid` (§10) |
| `/crm/lead/category/0/?bxrand=` (header `BX-ACTION-TYPE: get_dynamic`) | composite dynamic blocks | inline loader (Live) |
| `/crm/lead/list/?action_CRM_LEAD_LIST_V12=delete&ID=<id>&sessid=…` (as a grid request) | single-row delete | row context menu (DOM) |
| `/bitrix/components/bitrix/crm.lead.show/ajax.php?action=convert` | `MODE=CONVERT` (per-row conversion) | `BX.Crm.Conversion` converters `CRM_LEAD_LIST_V12_{1,2,3}` (inline) |
| `/bitrix/components/bitrix/crm.lead.details/ajax.php` | `PREPARE_EDITOR_HTML` (required-fields popup, code); **`LOAD`** (url-encoded) and **`SAVE`** (multipart; `ACTION_ENTITY_ID` empty = create), both **observed** (§10.2, §10.4) | partial_entity_editor (inline); lead card entity editor |
| `/bitrix/components/bitrix/crm.newentity.counter.panel/ajax.php?action=GET_NEW_ENTITY_IDS` | `ACTION=GET_NEW_ENTITY_IDS` | `BX.CrmNewEntityCounterPanel` after a Pull event (live function). `GET_LAST_ENTITY_ID` **observed** (§10) |
| `/bitrix/components/bitrix/main.ui.grid/settings.ajax.php` | grid user options (`setSort`, `setColumns`, `setPageSize`, `setColumnSizes`, `saveSettings`, …) | `main.ui.grid` (inline) |
| `/bitrix/components/bitrix/intranet.binding.menu/ajax.php` | toolbar "scripts / integrations" binding menu | inline |
| `/bitrix/components/bitrix/crm.lead.list/list.ajax.php` | `SAVE_PROGRESS`, `GET_ROW_COUNT`, `PREPARE_BATCH_CONVERSION`, `PROCESS_BATCH_CONVERSION`, `STOP_BATCH_CONVERSION`, `CHECK_ACTIVE_LEAD`, `DELETE` (long-running), `MODE=SEARCH` | progress_control, interface_grid, autorun, common, crm.min.js (Live URL) |
| `/bitrix/components/bitrix/crm.<entity>.list/list.ajax.php` | `MODE=SEARCH` | crm.min.js entity picker |
| `/bitrix/components/bitrix/crm.activity.editor/ajax.php?siteID=s1` (**not hit** by any captured action; tasks go through `tasks.v2.Task.add`, §10.2) | `COMPLETE`, `SET_PRIORITY`, `POSTPONE`, `DELETE`, `GET_ACTIVITY`, `GET_ACTIVITIES`, `GET_ACTIVITY_VIEW_DATA`, `GET_TASK`, `GET_WEBDAV_ELEMENT_INFO`, `GET_COMMUNICATION_HTML`, `GET_ACTIVITY_COMMUNICATIONS`, `GET_ACTIVITY_COMMUNICATIONS_PAGE`, `SAVE_ACTIVITY`, `SAVE_EMAIL`, `SAVE_WAIT`, `PREPARE_MAIL_TEMPLATE`, `GET_ENTITIES_DEFAULT_COMMUNICATIONS`, `SEARCH_COMMUNICATIONS`, `GET_ENTITY_COMMUNICATIONS` | activity, interface_grid, communication_search (Live URL) |
| `/bitrix/components/bitrix/crm.activity.planner/ajax.php?site_id=s1` | `ajax_action=ACTIVITY_SAVE`, `PLANNER_UPDATE`, `get_destination_data`, `CREATE_CALL_LIST`, `ADD_TO_CALL_LIST`, HTML popups | activity_planner, entity-list/panel |
| `/bitrix/components/bitrix/crm.activity.planner/slider.php` | planner slider page | activity_planner, common (`BX.Crm.Page`) |
| `/bitrix/components/bitrix/crm.activity.visit/ajax.php?site_id=s1` | `ajax_action=EDIT`, `GET_CARD`, `LOAD_SELECTOR` | visit |
| `/bitrix/components/bitrix/crm.lead.show/ajax.php` (also `crm.contact.show`, `crm.company.show`) | SIP recipient info (click-to-call) | common `CrmSipManager`, mini-card (Live URL) |
| `<entityEditorUrls[type]>` | `PREPARE_EDITOR_HTML` | partial_entity_editor |
| converter `serviceUrl` (`?action=convert&deal=Y…`) | `MODE=CONVERT` | common `CrmEntityConverter`, conversion |
| dedupe `serviceUrl` | `FIND_DUPLICATES`, `REBUILD_DUPLICATE_INDEX` | common `CrmDupController`, `CrmDuplicateManager` |
| requisite `serviceUrl` | `GET_REQUISITE_PRESETS`, `SKIP_CONVERT_REQUISITES`, `CONVERT_REQUISITES`, `SKIP_CONVERT_PS_REQUISITES`, `CONVERT_PS_REQUISITES` | common |
| search `serviceUrl` | `REBUILD_SEARCH_CONTENT` | common |
| `/bitrix/components/bitrix/crm.event.add/box.php?FORM_TYPE=LIST&ENTITY_TYPE=&ENTITY_ID=` | add history event dialog | interface_grid |
| `/bitrix/components/bitrix/crm.lead.mode/converter.php?site_id=` | lead-mode converter config slider | common `CrmLeadMode` |
| `/bitrix/tools/crm_lead_mode.php` | lead-mode popup HTML | common `CrmLeadMode` |
| `/bitrix/tools/disk/uf.php?action=uploadfile` and `?action=selectFile` | file attach | disk_uploader |
| `/bitrix/components/bitrix/main.ui.filter/settings.ajax.php` | filter settings | `main.ui.filter` (Live) |
| `/bitrix/components/bitrix/crm.document.view/slider.php?documentId=`, `crm.signdocument.view/slider.php?documentId=&memberHash=` | document sliders | router |

| `/bitrix/components/bitrix/crm.timeline/ajax.php?site=s1` | `GET_HISTORY_ITEMS` (`PARAMS[OWNER_TYPE_ID, OWNER_ID, GUID, NAVIGATION]`) | lead card timeline. **Observed** (§10.1) |
| `/bitrix/tools/uf.php` | user-field render (`mode=main.view|main.edit`) and `action=validate` | entity editor. **Observed** (§10) |
| `/bitrix/components/bitrix/crm.deal.details/ajax.php`, `/bitrix/components/bitrix/crm.kanban/ajax.old.php?action=get|status` | deal save, kanban load / stage move | deal kanban (outside lead-list scope). **Observed** (§10.3) |

### 4.4 Other channels

| Channel | Used for |
|---|---|
| `BX.userOptions.save(...)` | grid sort (`GRID_SET_SORT`), to-do ping offsets (`crm`), visit consent (`crm.activity.visit`) |
| `BX.UI.Analytics.sendData` (`ui.analytics`) | analytics events (conversion, stage changes) |
| Pull (`wss://rtc-v2-us1.bitrix24.com/subws2/`, live config) | `crm` / `CRM_CATEGORIES_UPDATED` (toolbar); `onPullEvent-crm` with tag `CRM_TIMELINE_LEAD`, commands `timeline_lead_add` / `timeline_lead_remove` / `timeline_lead_restore` (new-lead counter) |
| REST app placement `CRM_LEAD_LIST_MENU` | 3 marketplace apps loaded in the list menu on `onCrmLeadListInterfaceInit` |
| `BX.localStorage` cross-tab keys | `onCrmEntityCreate`, `onCrmEntityUpdate`, `onCrmEntityDelete`, `onCrmEntityConvert`, `onCrmEntityInvalidate`, `onCrmCallListUpdate`, `BX.Crm.onCrmEntityTodoNotificationSkip` |
| `sessionStorage` | `b24:form:compatible:loaders` (form_loader) |

---

## 5. Event reference: custom events on the lead list

| Event | Fired by | Consumed by (CRM JS) |
|---|---|---|
| `Grid::beforeRequest` | main.ui.grid | CrmUIGridExtension (`loaderData` override) |
| `Grid::updated` | main.ui.grid | CrmUIGridExtension (row count, lead edit state), entity-list/panel (enum cache) |
| `Grid::noEditedRows` | main.ui.grid | CrmUIGridExtension (deferred lead reload) |
| `BX.Main.grid:paramsUpdated` | main.ui.grid | CrmUIGridExtension.reloadLeadGrid |
| `BX.Main.Filter:beforeApply` | main.ui.filter | FilterDependentFields |
| `BXInterfaceGridAfterReload`, `BXInterfaceGridDeleteRow`, `BXInterfaceGridCheckColumn` | legacy grid | CrmInterfaceGridManager, CrmActivityEditor |
| `BX.Crm.EntityList.Panel:<command>` | grid action panel: handler strings in the panel's `data-items` JSON (§2.0) | entity-list/panel Router |
| `onPullEvent-crm` (tag `CRM_TIMELINE_LEAD`) | Pull client | `BX.CrmNewEntityCounterPanel` |
| `onCrmLeadListInterfaceInit` | list component | REST placement `CRM_LEAD_LIST_MENU` |
| `BX.Crm.<Op>Manager:onProcessComplete`, `BX.Crm.Autorun.BatchManager:onRunStateChange`, `ON_AUTORUN_PROCESS_STATE_CHANGE` | autorun | panel (deletion notice), interface_grid |
| `BX.Crm.BatchConversionManager:onProcessComplete` / `:onStop` | autorun | common (CrmLeadMode) |
| `BX.Crm.BatchMergeManager:onComplete` | merger | none observed |
| `CrmProgressControlBeforeSave` / `AfterSaveSucces` / `AfterSaveFailed` | progress_control | CrmUIGridExtension (lead row sync, edit gating) |
| `Crm.PartialEditorDialog.Close` / `.Error` | partial_entity_editor | progress_control, CrmUIGridExtension, conversion |
| `Crm.EntityConverter.Converted` / `SingleConverted` | common, conversion | CrmUIGridExtension (reload), progress_control |
| `onLocalStorageSet` (keys in §4.4) | `BX.localStorage` | CrmUIGridExtension, progress_control, merger, visit, todo-skip, BX.Crm.EntityEvent |
| `SidePanel.Slider:onCloseComplete` / `:onMessage` | SidePanel | CrmUIGridExtension, merger, activity_planner |
| `onCrmSelectorInit` / `onCrmSelectedItem` / `onCrmUnSelectedItem` | crm.min.js | form/selector consumers |
| `onAfterActivitySave`, `onActivityEditorClose` | activity_planner | activity_planner, list |
| `BX.Crm.ToolbarComponent:{TYPE_UPDATED,CATEGORIES_UPDATED,AUTOMATED_SOLUTION_UPDATED}` | toolbar-component | toolbar (category menu reload) |
| Pull `crm` / `CRM_CATEGORIES_UPDATED` | server | toolbar-component |
| `onFrameDataRequestFail` | composite loader | none in scope |

---

## 6. How this was produced, and its limits

- **Script list:** `Debugger.enable` replays `scriptParsed` for every script already loaded. The URLs were filtered on `/crm/`, and each source was taken with `Debugger.getScriptSource` (same bytes the browser ran, no re-download).
- **Inline setup code:** Chrome reports inline scripts under the page URL, and the composite loader ran the page's inline scripts as one anonymous 1.0 MB script. That block was saved separately with session tokens and e-mail addresses redacted, then searched for every CRM setup, endpoint and event call (§2.0). The group-action panel and row menus were read from the grid DOM's `data-items` / `data-actions`.
- **Live values** (grid ID, service URLs, filter config, stage list, grid and filter request functions, the new-entity counter's methods) came from `Runtime.evaluate` on the open tab. All of these calls only read.
- **How the code was read:**
  - In full: the page loader, `interface_grid`, `entity-list/panel`, `binder`, `filter-dependent-fields`, `kanban/*`, `form_loader`, the model files, `badge`, `message`, `entity-selector`, `restriction`, `name-service`.
  - In targeted sections (class definitions, every request site and event hook): `autorun`, `progress_control`, `common`, `crm`, `activity`, `activity_planner`, `partial_entity_editor`, `conversion`, `merger`, `mini-card`, `toolbar-component`, `router`, `analytics`.
  - The remaining small UI modules were checked by pattern search for requests and events.
  - `common.min.js` (252 KB) and `activity.min.js` (172 KB) were **not** read line by line outside those request and event sites.
- **Observed vs. code-derived:** the original read (§1–6) triggered no CRM actions. A later capture of four real actions (§10) confirms some of the paths above and corrects others; see §10.5. Everything §10 doesn't mark as observed is still derived from the code or the live config.
- **Minified names:** class names like `BX.CrmUIGridExtension` are real global names. Short names in bundles (`class l`, `class p`) are minified, and the exported names given here (`BatchManager`, `BatchAssignmentManager`, …) come from each bundle's export list.

---

# Part II: Additions (full-file reads, component scripts, captured traffic)

## 7. `common.min.js`: complete read

**Method:** the file was parsed with a JavaScript parser (acorn), not regex, and every call expression and every `this.<field> =` assignment was walked. Each hit is tagged with its owning `Class#method`. The parser's totals match a plain text count of the raw file: 22 HTTP calls (16 `BX.ajax(`, 2 `runAction`, 1 `runComponentAction`, 1 `ajax.post`, 1 `submitAjax`, 1 `loadScript`) and 168 event calls (48 `addCustomEvent`, 23 `onCustomEvent`, 33 `removeCustomEvent`, 31 `BX.bind`, 5 `subscribe`, and the rest `unbind` / `ready`). The file defines 85 classes.

**What is live on this page:** `common.min.js` is a library. Most of its classes are only constructed on detail, edit or settings pages. On the lead list, a runtime check finds `BX.CrmSipManager` (one instance, set up inline in §2.0), `BX.Crm.Page` (initialised) and `BX.CrmEntityType`. The duplicate controllers, long-running process dialogs, `GridAjaxLoader`, `CrmBizprocDispatcher`, `CrmRequisiteConverter`, the deal category selector and the filter user selectors all have zero instances. So of the 22 HTTP calls below, only the SIP recipient lookup and the `BX.Crm.Page` navigation are reachable from the list without first opening something else.

**Notes on the HTTP calls**
- `BX.GridAjaxLoader` is the **old** grid loader (`bxajaxid=…` plus `PAGEN_n` paging, HTML response). The current list does not use it; it uses `BX.Grid.Data.request` (§3.2).
- `BX.CrmEntityConverter#startRequest` is the generic conversion request (`MODE`, `ENTITY_ID`, `ENABLE_SYNCHRONIZATION`, `CONFIG`, `CONTEXT`, `ORIGIN_URL`). It is what the lead converters in §2.0 send to `crm.lead.show/ajax.php?action=convert`. On success it writes `BX.localStorage.set("onCrmEntityConvert", …, 10)` so other tabs hear of it, then opens the new entity or reloads the page.
- `BX.CrmLongRunningProcessDialog` speaks two protocols: D7 (`runAction(controller + "." + action)`, and `controller + ".cancel"` to stop) and legacy (`BX.ajax` to a service URL). Each step fires `ON_STATE_CHANGE`; the manager re-fires `ON_LONG_RUNNING_PROCESS_COMPLETE` when done.
- `BX.CrmDupController#_startSearchRequest` sends `ACTION=FIND_DUPLICATES` with `PARAMS` on field `keyup` / `blur`, after a delay. It runs on the old edit forms only.
- `BX.CrmLeadMode` handles switching CRM between "simple" mode (no leads) and "classic" mode. It posts `action=changeCrmType` and `popupClose`, checks `ACTION=CHECK_ACTIVE_LEAD` against `crm.lead.list/list.ajax.php`, and also posts to `/bitrix/tools/crm_lead_mode.php`.
- `BX.Crm.ComponentAjax#doSubmit` is a wrapper around `runComponentAction(className, actionName, {signedParameters, …})`. It fires `BX.Crm.EntityEditorAjax:onSubmit` or `:onSubmitFailure`.
- `BX.Crm.EntityEvent#fire` is the cross-tab bus used throughout CRM. It writes `BX.localStorage.set(<eventName>, {entityTypeId, entityId, …}, 10)`, and subscribers filter `onLocalStorageSet` by `entityTypeId` / `entityId` (see §2.7).

﻿#### common.min.js: HTTP calls (22)

| Owner (class#method) | Call | Target / URL expr | Action | Data keys |
|---|---|---|---|---|
| `BX.CrmSipRecipientInfoLoader#process` | `BX.ajax` | `n` |  | MODE, ENITY_TYPE, ENITY_ID |
| `BX.CrmBizprocDispatcher#_startRequest` | `BX.ajax` | `this._serviceUrl` | `t` | ACTION, ENTITY_TYPE_NAME, ENTITY_ID, PARAMS |
| `BX.CrmEntityTreeDispatcher#_startRequest` | `BX.ajax` | `this._serviceUrl` |  | ADDITIONAL_PARAMS, ENTITY_TYPE_NAME, ENTITY_ID, PARAMS |
| `BX.CrmLongRunningProcessDialog#_startRequest` | `BX.ajax.runAction` | `this._controller+"."+this._action` |  | e |
| `BX.CrmLongRunningProcessDialog#_startRequest` | `BX.ajax` | `this._serviceUrl` |  | e |
| `BX.CrmLongRunningProcessDialog#_stopRequest` | `BX.ajax.runAction` | `this._controller+".cancel"` |  | e |
| `BX.CrmDupController#_startSearchRequest` | `BX.ajax` | `this._serviceUrl` | `FIND_DUPLICATES` | ACTION, PARAMS, sessid |
| `BX.GridAjaxLoader#reload` | `BX.ajax` | `i` |  |  |
| `BX.GridAjaxLoader#loadPage` | `BX.ajax` | `n` |  |  |
| `BX.CrmEntityConverter#startRequest` | `BX.ajax` | `this.singRequestUrl(this._serviceUrl)` |  | MODE, ENTITY_ID, ENABLE_SYNCHRONIZATION, ENABLE_REDIRECT_TO_SHOW, ENABLE_SLIDER, CONFIG, CONTEXT, ORIGIN_URL |
| `BX.CrmRequisitePresetListLoader#start` | `BX.ajax` | `this._serviceUrl` | `GET_REQUISITE_PRESETS` | ENTITY_TYPE_NAME, ACTION |
| `BX.CrmRequisiteConverter#skip` | `BX.ajax` | `BX.Uri.removeParam(this._serviceUrl,"sessid")` | `SKIP_CONVERT_REQUISITES` | ACTION, sessid, PARAMS |
| `BX.CrmPSRequisiteConverter#skip` | `BX.ajax` | `this._serviceUrl` | `SKIP_CONVERT_PS_REQUISITES` | ACTION, PARAMS |
| `BX.CrmHtmlLoader#startRequest` | `BX.ajax` | `this._serviceUrl` | `this._action` | ACTION, PARAMS |
| `BX.CrmDataLoader#startRequest` | `BX.ajax` | `this._serviceUrl` | `this._action` | ACTION, PARAMS |
| `BX.Crm.AjaxForm#doSubmit` | `BX.ajax.submitAjax` | `this._elementNode` |  |  |
| `BX.Crm.ComponentAjax#doSubmit` | `BX.ajax.runComponentAction` | `this._className` |  |  |
| `BX.CrmLeadMode#sendAjax` | `BX.ajax` | `this.ajaxPath+"?analyticsModeChange="+this.currentCrmType+(t=="convertCompleted"?"&analyticsLeadConvertToDeal":"")` | `changeCrmType` | sessid, action, crmType |
| `BX.CrmLeadMode#confirmLeadConvert` | `BX.loadScript` | `["/bitrix/js/crm/progress_control.js"]` |  |  |
| `BX.CrmLeadMode#preparePopup` | `BX.ajax` | `"/bitrix/components/bitrix/crm.lead.list/list.ajax.php"` | `CHECK_ACTIVE_LEAD` | sessid, ACTION |
| `BX.CrmLeadMode#showPopup` | `BX.ajax` | `this.ajaxPath` | `popupClose` | sessid, action |
| `BX.CrmLeadMode#showPopup` | `BX.ajax.post` | `"/bitrix/tools/crm_lead_mode.php"` |  |  |

#### common.min.js: event wiring (168 calls, grouped by class)

| Class | Listens (`addCustomEvent` / `subscribe` / `bind`) | Fires (`onCustomEvent` / `emit`) | Removes |
|---|---|---|---|
| `(top)` | `DOMReady` |  |  |
| `BX.AddressFormatSelector` | `change` |  |  |
| `BX.Crm.ComponentAjax` | `(dynamic: this)` | `BX.Crm.EntityEditorAjax:onSubmit`, `BX.Crm.EntityEditorAjax:onSubmitFailure` |  |
| `BX.Crm.EntityEvent` | `(dynamic: (n,r)=>{if(r.entityTypeId===t&&r.entityId===e){i(n…)`, `(dynamic: (i,n)=>{if(n.entityTypeId===t){e(i,n)}})`, `onLocalStorageSet` |  | `(dynamic: t)`, `onLocalStorageSet` |
| `BX.Crm.Form` |  | `onBeforeSubmit`, `onSubmitCancel`, `onAfterSubmit` |  |
| `BX.CrmBizprocDispatcher` | `CrmInterfaceFormCreated`, `BX_CRM_INTERFACE_FORM_TAB_SELECTED`, `scroll` |  | `CrmInterfaceFormCreated`, `scroll` |
| `BX.CrmConversionSchemeSelector` | `BX.CrmEntityConverter:applyPermissions`, `click` |  | `click` |
| `BX.CrmDupController` | `onEntityDetailsTabShow`, `close`, `click` | `CrmDupControllerAfterInitialize`, `CrmDupControllerDelete` | `onEntityDetailsTabShow`, `click` |
| `BX.CrmDupControllerBankDetail` | `CrmFormBankDetailBlockCreate`, `CrmFormSettingManagerSectionRemove`, `CrmDupControllerDelete`, `CrmRequisitePopupFormManagerClosePopup`, `CrmFormBankDetailBlockRemove`, `CrmDupControllerAfterInitialize` | `CrmRequisiteBankDetailBlockGetParams` | `CrmFormBankDetailBlockCreate`, `CrmFormSettingManagerSectionRemove`, `CrmDupControllerDelete`, `CrmRequisitePopupFormManagerClosePopup`, `CrmFormBankDetailBlockRemove`, `CrmDupControllerAfterInitialize` |
| `BX.CrmDupControllerRequisite` | `CrmRequisiteEditFormCreate`, `CrmFormSettingManagerSectionRemove`, `CrmDupControllerDelete`, `CrmRequisitePopupFormManagerClosePopup`, `CrmDupControllerAfterInitialize`, `CrmDupControllerRequisiteFind`, `CrmRequisitePopupFormManagerSaveLock` | `CrmRequisitePopupFormManagerDoSave`, `CrmRequisiteEditFormGetParams` | `CrmRequisiteEditFormCreate`, `CrmFormSettingManagerSectionRemove`, `CrmDupControllerDelete`, `CrmRequisitePopupFormManagerClosePopup`, `CrmDupControllerAfterInitialize`, `CrmDupControllerRequisiteFind`, `CrmRequisitePopupFormManagerSaveLock` |
| `BX.CrmDupCtrlCommunication` | `CrmFieldMultiEditorItemCreated`, `CrmFieldMultiEditorItemDeleted` |  |  |
| `BX.CrmDupCtrlField` | `onEntityDetailsTabShow`, `keyup`, `focus`, `blur` |  | `onEntityDetailsTabShow`, `keyup`, `focus`, `blur` |
| `BX.CrmDuplicateManager` | `ON_STATE_CHANGE` | `(dynamic: "ON_"+this._entityTypeName+"_INDEX_REBUILD_COMPLET…)` |  |
| `BX.CrmDuplicateRenderer` | `click` |  | `click` |
| `BX.CrmDuplicateSummaryItem` | `click` |  |  |
| `BX.CrmDuplicateWarningDialog` | `keyup` |  |  |
| `BX.CrmEntityConverter` | `Crm.PartialEditorDialog.Close`, `(dynamic: this)` | `Crm.EntityConverter.Converted` | `Crm.PartialEditorDialog.Close` |
| `BX.CrmEntityFieldSynchronizationEditor` | `click` |  |  |
| `BX.CrmEntityManager` | `(dynamic: this)` |  |  |
| `BX.CrmEntitySelector` |  | `BX.CrmEntitySelector:select` |  |
| `BX.CrmEntityTreeDispatcher` | `CrmInterfaceFormCreated`, `BX_CRM_INTERFACE_FORM_TAB_SELECTED`, `scroll`, `click` |  | `CrmInterfaceFormCreated`, `scroll` |
| `BX.CrmHtmlLoader` | `click` |  | `click` |
| `BX.CrmLeadMode` | `BX.Crm.BatchConversionManager:onProcessComplete`, `BX.Crm.BatchConversionManager:onStop`, `(dynamic: this)`, `click` |  |  |
| `BX.CrmLongRunningProcessDialog` |  | `ON_CLOSE`, `ON_STATE_CHANGE` |  |
| `BX.CrmLongRunningProcessManager` | `ON_STATE_CHANGE` | `ON_LONG_RUNNING_PROCESS_COMPLETE` |  |
| `BX.CrmLongRunningProcessPanel` | `ON_LONG_RUNNING_PROCESS_COMPLETE`, `click` |  | `ON_LONG_RUNNING_PROCESS_COMPLETE`, `click` |
| `BX.CrmPSRequisiteConverter` | `ON_STATE_CHANGE` | `ON_PS_REQUISITE_TRANFER_COMPLETE` |  |
| `BX.CrmPreCallDialog` | `click` |  | `click` |
| `BX.CrmRequisiteConverter` | `ON_STATE_CHANGE` | `(dynamic: "ON_"+this._entityTypeName+"_REQUISITE_TRANFER_COM…)` |  |
| `BX.CrmSearchContentManager` | `ON_STATE_CHANGE` | `(dynamic: "ON_"+this._entityTypeName+"_SEARCH_CONTENT_REBUIL…)` |  |
| `BX.CrmSelector` | `click` |  |  |
| `BX.CrmSipManager` |  | `CRM_SIP_MANAGER_MAKE_CALL` |  |
| `BX.CrmSubscriber` | `(dynamic: s.subscribe())`, `(dynamic: this.getEventName())` |  | `(dynamic: this.getEventName())` |
| `BX.CrmUIFilterEntitySelector` | `BX.Main.Filter:customEntityFocus`, `BX.Main.Filter:customEntityBlur`, `BX.CrmEntitySelector:select` |  | `BX.Main.Filter:customEntityFocus`, `BX.Main.Filter:customEntityBlur` |
| `BX.CrmUserSearchPopup` | `keyup`, `focus`, `click` |  | `keyup`, `focus`, `click` |
| `BX.FilterUserSelector` | `BX.Main.Filter:customEntityFocus`, `BX.Main.Filter:customEntityBlur`, `keyup` |  | `keyup` |
| `BX.GridAjaxLoader` | `onAjaxInsertToNode` |  | `onAjaxInsertToNode` |
| `BX.InterfaceFilterFieldInfoProvider` | `AFTER_SET_FILTER_FIELDS`, `AFTER_GET_FILTER_FIELDS` | `InterfaceFilterFieldInfoProviderCreate` |  |
| `BX.NotificationPopup` | `mouseover`, `mouseout` |  |  |

#### common.min.js: storage and user options (4)

| Owner | Call | Args |
|---|---|---|
| `BX.CrmConversionSchemeSelector#onDisableHint` | `BX.userOptions.save` | `"crm.interface.toobar", "conv_scheme_selector", "enable_"+this.getId().toLowerCase()+"_hint", "N", false` |
| `BX.CrmEntityConverter#onRequestSuccess` | `BX.localStorage.set` | `"onCrmEntityConvert", h, 10` |
| `BX.CrmEntityConverter#onRequestSuccess` | `window.location.reload` |  |
| `BX.Crm.EntityEvent#fire` | `BX.localStorage.set` | `t, s, 10` |

#### common.min.js: navigation / windows (13)

| Owner | Call | Target |
|---|---|---|
| `BX.CrmEntityConverter#onRequestSuccess` | `BX.Crm.Page.open` | `a` |
| `BX.CrmDealCategorySelector#redirectToCreateUrl` | `BX.Crm.Page.open` | `BX.util.add_url_param(this._createUrl,{category_id:t})` |
| `BX.CrmDealCategorySelector#onMenuItemSelect` | `window.location =` | `this._categoryCreateUrl` |
| `BX.CrmEntityManager#innerCreateEntity` | `BX.Crm.Page.open` | `n` |
| `BX.CrmRemoteAction#execute` | `document.location.href =` | `t` |
| `BX.CrmDeletionConfirmDialog#onAction` | `window.location.href =` | `this._path` |
| `BX.Crm.Page#open` | `window.open` | `t` |
| `BX.Crm.Page#open` | `window.top.location.href =` | `t` |
| `BX.Crm.Page#openTab` | `window.open` | `t` |
| `BX.Crm.Page#openPage` | `window.top.location.href =` | `BX.util.remove_url_param(t,["IFRAME","IFRAME_TYPE"])` |
| `BX.Crm.Page#openSlider` | `window.top.BX.SidePanel.Instance.open` | `BX.util.add_url_param(t,{IFRAME:"Y",IFRAME_TYPE:"SIDE_SLIDER"})` |
| `BX.CrmLeadMode#sendAjax` | `document.location.href =` | `this.currentCrmType=="simple"?this.dealPath:this.leadPath` |
| `BX.CrmLeadMode#showConverterConfig` | `BX.SidePanel.Instance.open` | `"/bitrix/components/bitrix/crm.lead.mode/converter.php?site_id="+BX.message("SITE_ID")` |

#### common.min.js: instance state (fields written via `this.<field> =`, per class)

| Class | Fields | Written in |
|---|---:|---|
| `BX.AddressFormatSelector` | 5 | _id, _settings, _controlPrefix, _descrContainer, _typeInfos<br>methods: constructor, initialize |
| `BX.AnimatedResize` | 3 | _innerBlock, _mainBlock, _isOpen<br>methods: constructor, initialize, run |
| `BX.CmrSelectorMenu` | 8 | _id, _settings, _items, _encodeItems, _onSelectNotifier, _popup, _isOpened, _itemSelectHandler<br>methods: constructor, initialize, setupItems, open, onPopupDestroy, onPopupShow |
| `BX.CmrSelectorMenuItem` | 3 | _parent, _settings, _onSelectNotifier<br>methods: constructor, initialize |
| `BX.Collection` | 1 | _items<br>methods: constructor, initialize, removeAll |
| `BX.Crm.AjaxForm` | 1 | _config<br>methods: constructor, doInitialize |
| `BX.Crm.ComponentAjax` | 5 | _className, _actionName, _signedParameters, _callbacks, _getParameters<br>methods: constructor, doInitialize, addUrlParams |
| `BX.Crm.Form` | 3 | _id, _settings, _elementNode<br>methods: constructor, initialize |
| `BX.Crm.Page` | 1 | initialized<br>methods: initialize |
| `BX.CrmBizprocDispatcher` | 16 | _id, _settings, _container, _wrapper, _serviceUrl, _entityTypeName, _entityId, _formId, _tabId, _currentPage, _formManager, _isRequestRunning, _isLoaded, _waiter, _scrollHandler, _formManagerHandler<br>methods: constructor, initialize, loadIndex, setFormManager, _startRequest, _onRequestSuccess, _onRequestFailure |
| `BX.CrmConversionSchemeSelector` | 14 | _id, _settings, _entityId, _scheme, _isMenuShown, _menuId, _container, _containerClickHandler, _label, _button, _buttonClickHandler, _menuIiemClickHandler, _menuCloseHandler, _hint<br>methods: constructor, initialize, setScheme, showMenu, closeMenu, onMenuClose, createHint, onHintClose |
| `BX.CrmDataLoader` | 8 | _id, _settings, _params, _serviceUrl, _requestIsRunning, _notifier, _result, _action<br>methods: constructor, initialize, startRequest, onRequestSuccess, onRequestFailure |
| `BX.CrmDealCategorySelectDialog` | 7 | _id, _settings, _popup, _selector, _value, _isOpened, _closeNotifier<br>methods: constructor, initialize, open, onPopupDestroy, prepareContent, setValue, processSave, onPopupShow |
| `BX.CrmDealCategorySelector` | 8 | _id, _settings, _selectorMenu, _menuItemSelectHandler, _canCreateCategory, _createUrl, _categoryListUrl, _categoryCreateUrl<br>methods: constructor, initialize, getSelectorMenu |
| `BX.CrmDealConverter` | 1 | current<br>methods: getCurrent |
| `BX.CrmDeletionConfirmDialog` | 7 | _id, _settings, _name, _path, _messages, _dlg, _closeNotifier<br>methods: constructor, initialize, open |
| `BX.CrmDupController` | 22 | _id, _settings, _entityTypeName, _entityId, _enable, _isSingleMode, _groups, _requestIsRunning, _request, _searchData, _searchSummary, _warningDialog, _submits, _lastSummaryGroupId, _lastSummaryFieldId, _lastSubmit, _submitClickHandler, _beforeFormSubmitHandler, _onEntityDetailsTabShowHandler, _startDestroy, _serviceUrl, _ignoredItems<br>methods: constructor, initialize, enable, _startSearchRequest, _stopSearchRequest, _onSearchRequestSuccsess, _onSearchRequestFailure, _showSearchSummary, _closeSearchSummary, _openWarningDialog, _onWarningDialogClose, _refreshSearchSummary, _onSubmitClick, destroy |
| `BX.CrmDupControllerBankDetail` | 13 | _id, _settings, _dupControllerId, _dupController, _groups, _formFieldMap, _bankDetailBlockCreateHandler, _requisiteEditFormRemoveHandler, _dupControllerDeleteHandler, _requisitePopupCloseHandler, _bankDetailBlockRemoveHandler, _dupControllerAfterInitializeHandler, _bankDetailBlockGetParamsCallback<br>methods: constructor, initialize, setDupController, destroy |
| `BX.CrmDupControllerRequisite` | 15 | _id, _settings, _dupControllerId, _dupController, _groups, _formFieldMap, _requisiteEditFormCreateHandler, _requisiteEditFormRemoveHandler, _dupControllerDeleteHandler, _requisitePopupCloseHandler, _dupControllerAfterInitializeHandler, _requisiteEditFormGetParamsCallback, _dupControllerRequisiteFindHandler, _requisitePopupSaveLockHandler, _warningDialog<br>methods: constructor, initialize, setDupController, destroy, _openWarningDialog, _onWarningDialogClose |
| `BX.CrmDupCtrlBankDetail` | 3 | _fieldIndex, _firstField, _lastField<br>methods: constructor, addField, removeField |
| `BX.CrmDupCtrlBankDetailField` | 1 | _params<br>methods: constructor |
| `BX.CrmDupCtrlCommunication` | 5 | _communicationType, _container, _editorCreateItemHandler, _editorDeleteItemHandler, _editorId<br>methods: constructor, _afterInitialize |
| `BX.CrmDupCtrlField` | 13 | _id, _group, _element, _elementTitle, _value, _hasFosus, _elementTimeoutId, _elementTimeoutHandler, _elementKeyUpHandler, _elementFocusHandler, _elementBlurHandler, _onEntityDetailsTabShowHandler, _initialized<br>methods: constructor, initialize, setGroup, release, _onElementKeyUp, _onElementFocus, _onElementBlur, _clearElementTimeout, _onElementTimeout |
| `BX.CrmDupCtrlFieldGroup` | 4 | _id, _settings, _controller, _fields<br>methods: constructor, initialize, setController, clearFields |
| `BX.CrmDupCtrlFullName` | 3 | _nameField, _secondNameField, _lastNameField<br>methods: constructor, _afterInitialize, registerField, removeField, clearFields |
| `BX.CrmDupCtrlRequisite` | 3 | _fieldIndex, _firstField, _lastField<br>methods: constructor, addField, removeField |
| `BX.CrmDupCtrlRequisiteField` | 1 | _params<br>methods: constructor |
| `BX.CrmDupCtrlSingleField` | 2 | _paramName, _field<br>methods: constructor, _afterInitialize, registerField, removeField, clearFields |
| `BX.CrmDuplicateListPopup` | 6 | _id, _settings, _controller, _groupId, _popup, _contentWrapper<br>methods: constructor, initialize, show, _onPopupDestroy, _prepareContent |
| `BX.CrmDuplicateManager` | 4 | _id, _settings, _entityTypeName, _processDialogs<br>methods: constructor, initialize |
| `BX.CrmDuplicateSummaryItem` | 6 | _id, _settings, _groupId, _controller, _container, _link<br>methods: constructor, initialize |
| `BX.CrmDuplicateSummaryPopup` | 5 | _id, _settings, _controller, _items, _popup<br>methods: constructor, initialize, _prepareContent, show, _onPopupDestroy |
| `BX.CrmDuplicateWarningDialog` | 5 | _id, _settings, _controller, _popup, _contentWrapper<br>methods: constructor, initialize, show, _onPopupDestroy, _prepareContent |
| `BX.CrmDynamicCategorySelectDialog` | 8 | id, entityType, settings, popup, selector, value, isOpened, closeNotifier<br>methods: constructor, initialize, open, onPopupDestroy, prepareContent, setValue, processSave, onPopupShow |
| `BX.CrmEntityConverter` | 19 | _id, _settings, _config, _contextData, _mode, _entityId, _originUrl, _syncEditor, _syncEditorClosingListener, _enableSync, _enablePageRefresh, _enableRedirectToShowPage, _requestIsRunning, _dealCategorySelectDialog, _entityEditorDialog, _dealCategorySelectListener, _entityEditorDialogListener, _serviceUrl, _enableSlider<br>methods: constructor, initialize, onSyncEditorClose, onRequestSuccess, convert, setupSynchronization, startRequest, onRequestFailure, openEntityEditorDialog, onEntityEditorDialogClose |
| `BX.CrmEntityFieldSynchronizationEditor` | 14 | _id, _settings, _converter, _config, _fieldNames, _closingNotifier, _contentWrapper, _fieldWrapper, _foldButton, _foldButtonClickHandler, _checkBoxes, _resizer, _popup, _isClosingNotified<br>methods: constructor, initialize, setConfig, setFieldNames, prepareContent, onPopupClose, onPopupDestroy, show, notifyClosing |
| `BX.CrmEntityManager` | 3 | _id, _settings, _current<br>methods: constructor, initialize, getCurrent |
| `BX.CrmEntitySelector` | 6 | _id, _settings, _entityTypeNames, _isMultiple, _entityInfos, _entitySelectHandler<br>methods: constructor, initialize, onEntitySelect |
| `BX.CrmEntityTreeDispatcher` | 18 | _id, _settings, _container, _subContainer, _wrapper, _serviceUrl, _entityTypeName, _entityId, _formId, _tabId, _formManager, _isRequestRunning, _isLoaded, _waiter, _scrollHandler, _formManagerHandler, _moreButtonClickHandler, _entityButtonClickHandler<br>methods: constructor, initialize, _handleMoreButtonClickHandler, _handleEntityButtonClickHandler, setFormManager, _startRequest, _onRequestSuccess, _onRequestFailure |
| `BX.CrmEntityType` | 2 | captions, notFoundMessages<br>methods: setCaptions, setNotFoundMessages |
| `BX.CrmHtmlLoader` | 9 | _id, _settings, _params, _serviceUrl, _requestIsRunning, _button, _wrapper, _buttonClickHandler, _action<br>methods: constructor, initialize, startRequest, onRequestSuccess, onRequestFailure |
| `BX.CrmLeadConversionSchemeSelector` | 1 | _converter<br>methods: constructor, getConverter |
| `BX.CrmLeadConverter` | 4 | _entitySelectorId, _entitySelectHandler, _entitySelectCallback, current<br>methods: constructor, openEntitySelector, getCurrent |
| `BX.CrmLeadMode` | 12 | existActiveLeads, ajaxPath, message, leadPath, dealPath, isAdmin, isLeadEnabled, currentCrmType, manager, isConversionEventsBound, containerNode, typeBlocks<br>methods: init, preparePopup, changeCrmType, convertLead, click, showPopup |
| `BX.CrmLongRunningProcessDialog` | 22 | _id, _settings, _serviceUrl, _controller, _method, _params, _option, _initialOptions, _dlg, _buttons, _summary, _progressUI, _progressbar, _initialOptionsBlock, _isSummaryHtml, _isShown, _state, _cancelRequest, _requestIsRunning, _networkErrorCount, _requestHandler, _action<br>methods: constructor, initialize, _startRequest, show, _onDialogClose, _prepareDialogButtons, _prepareDialogContent, _setSummary, close, _setState, _stopRequest, _onRequestSuccess, _onRequestFailure, setAction |
| `BX.CrmLongRunningProcessManager` | 5 | _id, _settings, _serviceUrl, _actionName, _dialog<br>methods: constructor, initialize, run |
| `BX.CrmLongRunningProcessPanel` | 12 | _id, _settings, _prefix, _hasLayout, _active, _container, _wrapper, _link, _manager, _clickHandler, _processCompleteHandler, _message<br>methods: constructor, initialize, layout, cleanLayout, setActive |
| `BX.CrmMultiFieldViewer` | 5 | _id, _shown, _layout, _typeName, _settings<br>methods: constructor, initialize, show |
| `BX.CrmNotifier` | 2 | _sender, _listeners<br>methods: constructor, initialize, resetListeners |
| `BX.CrmOrderConverter` | 1 | current<br>methods: getCurrent |
| `BX.CrmPSRequisiteConverter` | 5 | _id, _settings, _serviceUrl, _processDialog, _processStateChangeHandler<br>methods: constructor, initialize, openProcessDialog, closeProcessDialog |
| `BX.CrmParamBag` | 1 | _params<br>methods: constructor, initialize, clear, merge |
| `BX.CrmPreCallDialog` | 10 | _id, _settings, _recipient, _params, _anchor, _dlg, _isShown, _makeCallButton, _closeCallBack, _onMakeCallButtonClickHandler<br>methods: constructor, initialize, show, _onDialogClose, close, _onMakeCallButtonClick, _preparePreCallDialogContent |
| `BX.CrmQuoteConverter` | 1 | current<br>methods: getCurrent |
| `BX.CrmRemoteAction` | 3 | _id, _settings, _redirectUrl<br>methods: constructor, initialize |
| `BX.CrmRequisiteConverter` | 13 | _id, _settings, _entityTypeName, _serviceUrl, _presetId, _presetList, _completeSkipRequest, _presetListLoader, _presetListLoadHandler, _presetSelector, _presetSelectHandler, _processDialog, _processStateChangeHandler<br>methods: constructor, initialize, onPresetSelect, onPresetListLoad, e, skip, openPresetListLoader, openPresetSelector, openProcessDialog, closeProcessDialog |
| `BX.CrmRequisitePresetListLoader` | 8 | _id, _settings, _entityTypeName, _serviceUrl, _callback, _isRequestRunning, _waiter, _resultData<br>methods: constructor, initialize, start, onRequestSuccess, onRequestFailure |
| `BX.CrmRequisitePresetSelectDialog` | 7 | _id, _settings, _popup, _contentWrapper, _list, _selector, _callback<br>methods: constructor, initialize, show, onPopupDestroy, prepareContent |
| `BX.CrmSearchContentManager` | 4 | _id, _settings, _entityTypeName, _processDialogs<br>methods: constructor, initialize |
| `BX.CrmSelector` | 12 | _id, _selectedValue, _settings, _view, _container, _wrapper, _outerWrapper, _items, _encodeItems, _onSelectNotifier, _popup, _isPopupShown<br>methods: constructor, initialize, selectItem, layout, clearLayout, showPopup, _onPopupDestroy, _onPopupShow |
| `BX.CrmSipManager` | 5 | _id, _settings, _serviceUrls, _recipientInfos, _current<br>methods: constructor, initialize, getCurrent |
| `BX.CrmSipRecipientInfoLoader` | 6 | _settings, _serviceUrl, _recipient, _params, _anchor, _callBack<br>methods: constructor, initialize |
| `BX.CrmSubscriber` | 6 | _id, _element, _eventName, _callback, _settings, _handler<br>methods: constructor, initialize |
| `BX.CrmUIFilterEntitySelector` | 7 | _id, _settings, _fieldId, _control, _entitySelector, _filterOpenHandler, _filterCloseHandler<br>methods: constructor, initialize, onCustomEntitySelectorOpen, onCustomEntitySelectorClose, open |
| `BX.CrmUserSearchPopup` | 17 | _id, _search_input, _data_input, _componentName, _componentContainer, _componentObj, _serviceContainer, _zIndex, _dlg, _dlgDisplayed, _currentUser, _searchKeyHandler, _searchFocusHandler, _externalClickHandler, _clearButtonClickHandler, _userSelectorInitCounter, _clearButton<br>methods: constructor, initialize, _onBeforeDelete, _initializeUserSelector, setZIndex, open, select, _handleUserSelect |
| `BX.FilterUserSelector` | 13 | _id, _settings, _fieldId, _control, _currentUser, _componentName, _componentObj, _componentContainer, _serviceContainer, _zIndex, _isDialogDisplayed, _dialog, _inputKeyPressHandler<br>methods: constructor, initialize, onCustomEntitySelectorOpen, onCustomEntitySelectorClose, onSelect, open, onDialogShow, onDialogClose, onDialogDestroy |
| `BX.GridAjaxLoader` | 10 | _id, _settings, _url, _method, _data, _dataType, _ajaxId, _ajaxInsertHandler, _urlAjaxIdRegex, _urlPageNumRegexes<br>methods: constructor, initialize |
| `BX.InterfaceFilterFieldInfoProvider` | 5 | _id, _settings, _infos, _setFildsHandler, _getFildsHandler<br>methods: constructor, initialize |
| `BX.NotificationPopup` | 8 | _id, _settings, _popup, _contentWrapper, _title, _timeout, _timeoutId, _messages<br>methods: constructor, initialize, show, onPopupDestroy, prepareContent, _onMouseOut |

## 8. `activity.min.js`: complete read

**Method:** same as §7. The parser's totals match a raw text count: 19 HTTP calls (18 `BX.ajax(`, 1 `loadScript`) and 32 event calls (3 `addCustomEvent`, 3 `onCustomEvent`, 2 `removeCustomEvent`, 15 `BX.bind`, plus unbinds). The file defines 16 classes.

**Live instance on this page:** one editor, `BX.CrmActivityEditor.items["CRM_LEAD_LIST_V12_activity_editor"]`, with `ownerType = "LEAD"` and `serviceUrl = /bitrix/components/bitrix/crm.activity.editor/ajax.php?siteID=s1&sessid=…`.

**Every HTTP call goes to that one URL.** The URL variables in the table below (`s`, `a`, `n`, …) are all `BX.util.add_url_param(this.getSetting("serviceUrl"), {action:"<lowercase action>", id?, ownertype?, ownerid?})`. The POST body repeats the action in upper case as `ACTION`. For example, `deleteActivity` posts `?id=N&action=delete&ownertype=LEAD&ownerid=M` with body `{ACTION:"DELETE", ITEM_ID, OWNER_TYPE, OWNER_ID, CONTEXT_OWNER_TYPE_ID?, CONTEXT_OWNER_ID?}`. The full action set is:

| `ACTION` | Body keys (beyond `ACTION`) | Triggered by |
|---|---|---|
| `COMPLETE` | `COMPLETED` (0/1), `ITEM_ID`, `OWNER_TYPE`, `OWNER_ID` | ticking an activity done |
| `SET_PRIORITY` | `ITEM_ID`, `PRIORITY`, `OWNER_TYPE`, `OWNER_ID` | priority toggle |
| `POSTPONE` | `OFFSET` (seconds), `ITEM_ID`, `OWNER_TYPE`, `OWNER_ID` | postpone menu |
| `GET_ACTIVITY` | `ID`, `OWNER_TYPE`, `OWNER_ID` | view or edit dialog open |
| `DELETE` | `ITEM_ID`, `OWNER_TYPE`, `OWNER_ID`, `CONTEXT_OWNER_TYPE_ID?`, `CONTEXT_OWNER_ID?` | delete, after a `confirm()` unless silent |
| `SAVE_WAIT` | `DATA` | "wait" (pause automation) |
| `GET_ACTIVITIES` | `OWNER_TYPE`, `OWNER_ID`, `COMPLETED` (1 for the history editor) | `reloadItems` |
| `GET_TASK` | `OWNER_TYPE`, `OWNER_ID`, `TASK_ID`, `ITEM_ID?` | task popup callbacks `onPopupTaskAdded` / `Changed` |
| `GET_WEBDAV_ELEMENT_INFO` | `ELEMENT_ID` | attachment display |
| `GET_COMMUNICATION_HTML` | `TYPE_NAME`, `VALUE` | phone/e-mail chip rendering |
| `GET_ACTIVITY_COMMUNICATIONS` | `ID` | communications list |
| `GET_ACTIVITY_COMMUNICATIONS_PAGE` | `ID`, `PAGE_SIZE`, `PAGE_NUMBER` | communications list paging |
| `GET_ACTIVITY_VIEW_DATA` | `PARAMS` | view dialog data |
| `SAVE_ACTIVITY` | `DATA` (whole call/meeting form) | `BX.CrmActivityCalEvent` save |
| `PREPARE_MAIL_TEMPLATE` | `TEMPLATE_ID`, `OWNER_TYPE`, `OWNER_ID`, `CONTENT_TYPE:"BBCODE"` | e-mail template pick |
| `SAVE_EMAIL` | `DATA` (whole e-mail form) | `BX.CrmActivityEmail` send |

**State and events of note**
- `BX.CrmActivityEditor` keeps `_items` (activity rows), `_onActivityChangeHandlers` (the list registers its grid reload here, see §2.0), `_isLocked` / `_lockMessage`, and `_markAsCompletedOnView`.
- It listens for `BXInterfaceGridAfterReload` (`attachInterfaceGridReload`) and `CrmBeforeEventPageReload`. It fires `toolbarBuildUp`, `release` and `CrmActivityEditorFlvPlayerLoaded`.
- `addTask` and `openActivityDialog` open sliders (`BX.SidePanel.Instance.open`), or fall back to `window.top.location.href` when no slider is available.
- `loadFlvPlayer` calls `BX.loadScript(BX.CrmActivityEditor.flashPlayerApiUrl)`. It is legacy code for recorded calls.

﻿#### activity.min.js: HTTP calls (19)

| Owner (class#method) | Call | Target / URL expr | Action | Data keys |
|---|---|---|---|---|
| `BX.CrmActivityEditor#_completeActivity` | `BX.ajax` | `s` | `COMPLETE` | ACTION, COMPLETED, ITEM_ID, OWNER_TYPE, OWNER_ID |
| `BX.CrmActivityEditor#setActivityPriority` | `BX.ajax` | `a` | `SET_PRIORITY` | ACTION, ITEM_ID, PRIORITY, OWNER_TYPE, OWNER_ID |
| `BX.CrmActivityEditor#postponeActivity` | `BX.ajax` | `a` | `POSTPONE` | ACTION, OFFSET, ITEM_ID, OWNER_TYPE, OWNER_ID |
| `BX.CrmActivityEditor#viewActivity` | `BX.ajax` | `n` | `GET_ACTIVITY` | ACTION, ID, OWNER_TYPE, OWNER_ID |
| `BX.CrmActivityEditor#editActivity` | `BX.ajax` | `n` | `GET_ACTIVITY` | ACTION, ID, OWNER_TYPE, OWNER_ID |
| `BX.CrmActivityEditor#deleteActivity` | `BX.ajax` | `c` |  | d |
| `BX.CrmActivityEditor#saveWait` | `BX.ajax` | `i` | `SAVE_WAIT` | ACTION, DATA |
| `BX.CrmActivityEditor#reloadItems` | `BX.ajax` | `t` | `GET_ACTIVITIES` | ACTION, OWNER_TYPE, OWNER_ID, COMPLETED |
| `BX.CrmActivityEditor#_handleTaskAdd` | `BX.ajax` | `e` | `GET_TASK` | ACTION, OWNER_TYPE, OWNER_ID, TASK_ID |
| `BX.CrmActivityEditor#_handleTaskChange` | `BX.ajax` | `i` | `GET_TASK` | ACTION, ITEM_ID, OWNER_TYPE, OWNER_ID, TASK_ID |
| `BX.CrmActivityEditor#getWebDavElementInfo` | `BX.ajax` | `i` | `GET_WEBDAV_ELEMENT_INFO` | ACTION, ELEMENT_ID |
| `BX.CrmActivityEditor#getCommunicationHtml` | `BX.ajax` | `n` | `GET_COMMUNICATION_HTML` | ACTION, TYPE_NAME, VALUE |
| `BX.CrmActivityEditor#getActivityCommunications` | `BX.ajax` | `r` | `GET_ACTIVITY_COMMUNICATIONS` | ACTION, ID |
| `BX.CrmActivityEditor#getActivityCommunicationsPage` | `BX.ajax` | `s` | `GET_ACTIVITY_COMMUNICATIONS_PAGE` | ACTION, ID, PAGE_SIZE, PAGE_NUMBER |
| `BX.CrmActivityEditor#getActivityViewData` | `BX.ajax` | `i` | `GET_ACTIVITY_VIEW_DATA` | ACTION, PARAMS |
| `BX.CrmActivityEditor#loadFlvPlayer` | `BX.loadScript` | `BX.CrmActivityEditor["flashPlayerApiUrl"]` |  |  |
| `BX.CrmActivityCalEvent#_handleAcceptButtonClick` | `BX.ajax` | `d` | `SAVE_ACTIVITY` | ACTION, DATA |
| `BX.CrmActivityEmail#applyTemplate` | `BX.ajax` | `n` | `PREPARE_MAIL_TEMPLATE` | ACTION, TEMPLATE_ID, OWNER_TYPE, OWNER_ID, CONTENT_TYPE |
| `BX.CrmActivityEmail#_handleSaveBtnClick` | `BX.ajax` | `h` | `SAVE_EMAIL` | ACTION, DATA |

#### activity.min.js: event wiring (32 calls, grouped by class)

| Class | Listens (`addCustomEvent` / `subscribe` / `bind`) | Fires (`onCustomEvent` / `emit`) | Removes |
|---|---|---|---|
| `BX.CrmActivity` | `click` |  |  |
| `BX.CrmActivityCalEvent` | `CrmActivityEditorFlvPlayerLoaded`, `dblclick` |  |  |
| `BX.CrmActivityCommunication` | `click` |  | `click` |
| `BX.CrmActivityDelivery` | `(dynamic: this)` |  |  |
| `BX.CrmActivityEditor` | `CrmBeforeEventPageReload`, `BXInterfaceGridAfterReload`, `click` | `toolbarBuildUp`, `release`, `CrmActivityEditorFlvPlayerLoaded` | `CrmBeforeEventPageReload`, `click` |
| `BX.CrmActivityEmail` | `dblclick` |  |  |
| `BX.CrmActivityMenu` | `click` |  | `click` |

#### activity.min.js: navigation / windows (10)

| Owner | Call | Target |
|---|---|---|
| `BX.CrmActivityEditor#openActivityDialog` | `BX.SidePanel.Instance.open` | `e` |
| `BX.CrmActivityEditor#openActivityDialog` | `window.top.location.href =` | `e` |
| `BX.CrmActivityEditor#openActivityDialog` | `BX.SidePanel.Instance.open` | `u` |
| `BX.CrmActivityEditor#openActivityDialog` | `window.top.location.href =` | `u` |
| `BX.CrmActivityEditor#openActivityDialog` | `BX.SidePanel.Instance.open` | `e` |
| `BX.CrmActivityEditor#openActivityDialog` | `window.top.location.href =` | `e` |
| `BX.CrmActivityEditor#viewActivity` | `BX.Crm.Page.open` | `i["_settings"]["customViewLink"]` |
| `BX.CrmActivityEditor#viewActivity` | `BX.Crm.Page.open` | `i["ACTIVITY"]["customViewLink"]` |
| `BX.CrmActivityEditor#addTask` | `BX.SidePanel.Instance.open` | `a` |
| `BX.CrmActivityEditor#addTask` | `window.top.location.href =` | `a` |

#### activity.min.js: instance state (fields written via `this.<field> =`, per class)

| Class | Fields | Written in |
|---|---:|---|
| `BX.CrmActivity` | 4 | _viewMode, _settings, _editor, _row<br>methods: constructor, initialize, setSettings, setRow |
| `BX.CrmActivityCalEvent` | 34 | _settings, _options, _cntWrapper, _ttlWrapper, _dlgID, _dlg, _dlgMode, _dlgCfg, _onSaveHandlers, _onDlgCloseHandlers, _editor, _communication, _communicationSearch, _isChanged, _buttonId, _uploaderName, _storageTypeId, _storageElementInfos, _owner, _userSearchPopup, _salt, _callCreationHandler, _meetingCreationHandler, _emailCreationHandler, _taskCreationHandler, _expandHandler, _titleMenu, _expanded, _communicationWaiter, _communicationsReady, … (+4)<br>methods: constructor, initialize, _prepareEditDlgContent, _prepareViewDlgContent, _prepareEditDlgTitle, _prepareViewDlgTitle, openDialog, _addCommunication, deleteCommunication, _handleStatusChange, _setPriority, _handleAcceptButtonClick, _handleCancelButtonClick, _setupOwner, _handleDeleteOwnerClick, _handleExpand, _prepareCommunicationWaiter, _loadCommunications, processDataLoadingResponse, _releaseFlvPlayers, closeDialog, _openCommunicationDialog, _handleCommunicationDialogClose |
| `BX.CrmActivityCommunication` | 6 | _settings, _activity, _wrapper, _isValid, _sipCallButton, _sipCallButtonClickHandler<br>methods: constructor, initialize, layout, cleanupLayout |
| `BX.CrmActivityCommunicationListDialog` | 11 | _id, _settings, _editor, _activity, _popup, _wrapper, _paginator, _commBlock, _prevPageButton, _communications, _nextPageButton<br>methods: constructor, initialize, open, _onPopupClose, _prepareContent, _onPageLoad |
| `BX.CrmActivityCommunicationPaginator` | 10 | _editor, _pageSize, _pageNumber, _pageCount, _pages, _callback, _activityChangeHandler, _id, _settings, _activityId<br>methods: constructor, initialize, getPage, setupPageData |
| `BX.CrmActivityDelivery` | 6 | _settings, _editor, _ownerID, _ownerType, _orderList, _additionalOrders<br>methods: constructor, initialize |
| `BX.CrmActivityDirection` | 1 | _items<br>methods: setListItems |
| `BX.CrmActivityEditor` | 19 | _id, _settings, _items, _onActivityChangeHandlers, _saveHandler, _dlgCloseHandler, _dlgOpenerId, _createEventHandler, _createTaskHandler, _createCallHandler, _createMeetingHandler, _createEmailCreateHandler, _eventListPageReloadHandler, _markAsCompletedOnView, _isLocked, _lockMessage, _initialized, _default, invalidateTaskPopupOverlayCallback<br>methods: constructor, initialize, setItems, openActivityDialog, addEvent, _onEventListPageReload, setLocked, setLockMessage, release, setDefault, create, attachInterfaceGridReload |
| `BX.CrmActivityEmail` | 35 | _settings, _options, _cntWrapper, _ttlWrapper, _dlg, _dlgMode, _dlgCfg, _onSaveHandlers, _onDlgCloseHandlers, _editor, _communications, _communicationSearch, _communicationSearchController, _isChanged, _buttonId, _uploaderName, _storageTypeId, _owner, _salt, _callCreationHandler, _meetingCreationHandler, _emailCreationHandler, _taskCreationHandler, _expandHandler, _titleMenu, _expanded, _templateSelector, _templateId, _communicationWaiter, _communicationsReady, … (+5)<br>methods: constructor, initialize, _prepareEditDlgContent, _prepareViewDlgContent, _prepareEditDlgTitle, _prepareViewDlgTitle, openDialog, closeDialog, _openCommunicationDialog, _handleCommunicationDialogClose, _handleSaveBtnClick, _handleCloseBtnClick, _setupOwner, _handleDeleteOwnerClick, _handleExpand, applyTemplate, _prepareCommunicationWaiter, processViewDataResponse, _prepareCommunications, _destroyLargeAttachment, _initializeLargeAttachment |
| `BX.CrmActivityMenu` | 10 | _id, _settings, _createEmailListeners, _createTaskListeners, _createCallListeners, _createMeetingListeners, _documentClickHandler, _isPopupMenuShown, _wrapper, _popupMenu<br>methods: constructor, initialize, showPopupMenu, layout |
| `BX.CrmActivityNotifyType` | 1 | _items<br>methods: setListItems |
| `BX.CrmActivityPriority` | 1 | _items<br>methods: setListItems |
| `BX.CrmActivityStatus` | 1 | _items<br>methods: setListItems |
| `BX.CrmActivityType` | 1 | _items<br>methods: setListItems |

## 9. Component scripts: `/bitrix/components/bitrix/crm.*/`

**Scope:** every script under `/bitrix/components/bitrix/crm.*` that the lead-list tab has parsed. There are 6 files, 35 KB in all, and all of them are in the DOM as `<script src>`. No cached bundle (`/bitrix/cache/js/…`) contains other `crm.*` component scripts. Each file was read in full and also run through the parser from §7. Component scripts used only by other pages (for example `crm.lead.details`) are not loaded here. If they turn up in the captured traffic (§10), that will be noted there.

| Component / template | Size | Class | Instantiated on this page? |
|---|---:|---|---|
| `crm.router/.default` | 1.6 KB | `BX.Crm.Component.Router` | yes: `bindAnchor` (§2.0) |
| `crm.lead.menu/.default` | 1.2 KB | `BX.Crm.Lead.Menu` (static) | used from toolbar menu `onclick` strings |
| `crm.deal_category.panel/tiny` | 1.8 KB | `BX.Crm.Deal.Category.Panel` | not on the lead list (deal pipelines only) |
| `crm.newentity.counter.panel/.default` | 7.5 KB | `BX.CrmNewEntityCounterPanel` | yes: `"new_entity_counter_panel"` |
| `crm.entity.counter.panel/.default` | 11.9 KB | `BX.Crm.EntityCounterPanel`, `EntityCounterManager`, `EntityCounterFilterManager`, `EntityCounterType` | yes: `"counter_panel_container"` |
| `crm.dedupe.autosearch/.default` | 11.4 KB | `BX.Crm.DedupeAutosearch` | yes: `setDefault(create({componentName:'bitrix:crm.dedupe.autosearch', entityTypeId:1, mergerUrl:'/crm/lead/merge/', dedupeListUrl:'/crm/lead/dedupelist/', intervals:[1,7,14,30,182,0 days], selectedInterval:'0', status:''}))` |

### 9.1 `crm.router` (`BX.Crm.Component.Router`)
- **Purpose:** registers SidePanel (slider) link rules so that CRM links open in sliders.
- **Key functions:**
  - `bindAnchor(roots, rule)` and `bindAnchors(roots, rules)` prepend each root path to every `rule.condition`, wrap `rule.options` so that `copyLinkLabel` gets a `newWindowUrl`, and call `BX.SidePanel.Instance.bindAnchors({rules})`.
  - When the page is itself inside a slider, `bindAnchor` loads `/bitrix/components/bitrix/crm.router/templates/.default/script.js` into the **root** window with `BX.load` and binds the rules there.
  - It de-duplicates by `JSON.stringify([roots, rule])`.
- **HTTP:** none, apart from that one `BX.load` of its own script into the root window.
- **Events:** none.

### 9.2 `crm.lead.menu` (`BX.Crm.Lead.Menu`)
- `onClickDelete(title, content, okText, url, {type})`: shows a `BX.CDialog` confirm, then navigates with `window.location.href = url`. For `type === "import"` it first sends `BX.UI.Analytics.sendData(Import.EditEvent…setIsDeleteButton())`.
- `onClickConfigStatuses(url)`: opens the stages and pipelines ("sales tunnels") editor in a slider. `onClose` checks `SalesTunnels.Manager.getLastInstance().isChanged`. If the stages changed, it reloads the slider and calls `_onFindButtonClick()` on every filter in `window.top.BX.Main.filterManager`, which re-applies them and so reloads the grid with the new stages.
- **HTTP:** none directly; deletion is a GET navigation to the given URL.

### 9.3 `crm.deal_category.panel/tiny` (`BX.Crm.Deal.Category.Panel`, extends `EventEmitter`)
- This is the pipeline switcher button with its drop-down menu (`CATEGORY {ID, NAME, URL, COUNTER}`). The last menu item opens the tunnels slider.
- `reload()` calls `BX.ajax.runComponentAction("bitrix:crm.deal_category.panel", "getComponent", {data:{params: componentParams}})` → `{data:{html}}`, which replaces the container and destroys the menu.
- Closing the tunnels slider runs `reload()` and re-applies every filter, as in §9.2.
- It is not instantiated on the lead list. It is loaded because the toolbar includes the component.

### 9.4 `crm.newentity.counter.panel` (`BX.CrmNewEntityCounterPanel`)
This is the "N new leads" banner summarised in §3.6. The full behaviour from the source:

| Step | Code |
|---|---|
| init | `BX.addCustomEvent("onPullEvent-crm", onPullEvent)`; `extendWatch()` calls `BX.PULL.extendWatch("CRM_TIMELINE_LEAD")` **every 1 s** (a self-rescheduling timeout) to keep the tag subscription alive; `BX.addCustomEvent(window, "Grid::beforeRequest", onGridReload)`; renders the counter and binds `click` |
| Pull command | maps the command through `pullCommands`. `add` or `remove` → `cancelRefresh()` and then `refresh()` = `setTimeout(doRefresh, 60000)` (debounce: refreshes 60 s after the **last** event). `restore` is mapped but ignored |
| `doRefresh` | `POST <serviceUrl>&action=GET_NEW_ENTITY_IDS`, `dataType:json`, body `{ACTION:"GET_NEW_ENTITY_IDS", LAST_ENTITY_ID, ENTITY_TYPE_ID:1, CATEGORY_ID:"" or N}` → `DATA.NEW_ENTITY_COUNT` → `setupCounter(n)` (animates ±, caps at "99+", shows or hides the banner) |
| any grid request for its grid | `Grid::beforeRequest` with a matching `gridId` → `cancelRefresh()` and then `reset()`: counter to 0, then `POST …&action=GET_LAST_ENTITY_ID`, body `{ACTION:"GET_LAST_ENTITY_ID", ENTITY_TYPE_ID:1}` → `DATA.LAST_ENTITY_ID` becomes the new baseline |
| banner click | `BX.Main.gridManager.reload(gridId)`, which fires `beforeRequest`, which resets the counter |
| `release()` | removes both custom event handlers |

### 9.5 `crm.entity.counter.panel` (`BX.Crm.EntityCounterPanel` and helpers)
These are the "My items: Incoming / Planned / More" counter chips above the grid.

- **Live config:** `entityTypeId:1`, `entityTypeName:"LEAD"`, the current user's id and name (not reproduced here), and codes `crm_lead_c0_incomingchannel`, `crm_lead_c0_current`, `crm_lead_c0_all`, plus the `_excl` variants for other users. Also `extras:{CATEGORY_ID:0}`, `withExcludeUsers:true`, `filterLastPresetId:"crm-counter-filter-last-preset-1-0"`, `filterResponsibleFiledName:"ASSIGNED_BY_ID"`. Each data item carries a `URL` such as `/crm/lead/category/0/?counter=incomingchannel&clear_nav=Y&extras[CATEGORY_ID]=0`.
- **Counter types** (`EntityCounterType`): `IDLE=1`, `PENDING=2`, `OVERDUE=4`, `INCOMING_CHANNEL=8`, `READY_TODO=16`, `CURRENT=20` (= `READY_TODO | OVERDUE`), `ALL_DEADLINE_BASED=7`, `ALL=31`.
- **Clicking a chip** (`BX.UI.CounterPanel.Item:activate` → `#S`):
  1. It saves the current filter preset to user options: `BX.userOptions.save("crm", "crm-counter-filter-last-preset-1-0", "", JSON.stringify({presetId, fields?}))`.
  2. It then sets the filter fields `{ACTIVITY_COUNTER:{0:"8"}` (or `{0:"4",1:"16"}` for CURRENT), `ASSIGNED_BY_ID:{0:'["user","<id>"]'}` (or `'["meta-user","other-users"]'`), `ASSIGNED_BY_ID_label:[name]}` and calls `api.apply({COUNTER:"CRM_LEAD_COUNTER_TYPE_<n>"})`.
  3. That runs the normal filter-apply path in §3.3, so the grid reloads.
- **Deactivating a chip** restores the saved preset: `api.setFields(saved.fields)` and `apply()`, or `setFilter({preset_id})`.
- **Staying in sync with the filter:** on `BX.Main.Filter:apply` it re-reads `getFilterFieldsValues()` and works out which chip, if any, matches the current filter (`isFiltered`: the responsible user matches, `ACTIVITY_COUNTER` matches, and no other field is set). It then activates or deactivates the chips without firing events.
- **Live counter updates** (`EntityCounterManager.bindEvents`):
  - It subscribes to `onPullEvent-main` (debounced 3 s) and acts only on command `user_counter`, taking the payload for the current `SITE_ID`.
  - Counter values that match the panel's codes are compared with the cached ones. Any change fires `BX.Crm.EntityCounterManager:onRecalculate`, and the panel updates the chip values and colours: `DANGER` for IDLE, OVERDUE or CURRENT above 0; `SUCCESS` for INCOMING_CHANNEL above 0.
  - **If any value is −1** (the server marks it stale), it calls `BX.ajax.runAction("crm.counter.list", {data:{entityTypeId:1, extras:{CATEGORY_ID:0}, withExcludeUsers:1}})` → `data` holds the counter map.
  - It is paused while the tab is hidden (`visibilitychange`) or a slider is open (`SidePanel.Slider:onOpen` / `onClose`), and it catches up on the last payload when the page becomes visible again.
- **Locked mode:** if `lockedCallback` is set (a tariff restriction), clicking runs `eval(lockedCallback)` instead. Here it is empty.

### 9.6 `crm.dedupe.autosearch` (`BX.Crm.DedupeAutosearch`)
This is the background duplicate auto-merge. On this page its `status` is empty and the interval is `0` (off), so it stays idle.

- **Pull:**
  - `BX.PULL.subscribe({type: Server, moduleId:"crm", command:"dedupe.autosearch.startMerge"})` filters on `entityTypeId`, updates `status` and `progressData`, then calls `tryToStartMerge()`.
  - `command:"dedupe.autosearch.mergeComplete"` sets status to `CONFLICTS_RESOLVING` if `CONFLICT_COUNT > 0` and shows a notification with a "Resolve conflicts" action that opens `/crm/lead/merge/?is_automatic=yes`.
- **Status machine:**
  - `READY_TO_MERGE` shows the "N duplicates found among M" notification, then the settings popup.
  - `MERGING` calls `startMerging()`.
  - `CONFLICTS_RESOLVING` shows the merge-complete notification.
- **Leader election between tabs** (so that only one tab runs the merge):
  1. After a delay, the tab writes `BX.localStorage.set("BX.Crm.onCrmEntityAutosearchStartMerge", {entityTypeId, instanceId}, 5)`.
  2. Other tabs that are already `ready` or `merging` answer through `…MergeStatusNotify`; the lower `instanceId` wins.
  3. If no one objects within 5 s, this tab sets itself to `merging` and runs `doMerge`.
- **HTTP (all through `runComponentAction("bitrix:crm.dedupe.autosearch", …, {mode:"class", signedParameters})`):**
  - `merge` with `{mergeId: instanceId}` → `data.{MERGE_ID, STATUS}`. If `MERGE_ID` matches this tab and the status isn't `COMPLETED`, it repeats every 400 ms. If another tab owns the merge, it backs off 30–40 s.
  - `setExecInterval` with `{interval}`, from the settings popup.
  - `getStatistic` → `data.conflictsCount`.
- **After the merge slider closes:** it reloads the kanban if one is present, then `top.BX.Main.gridManager.getInstanceById("CRM_LEAD_LIST_V12").reload()`.

### 9.7 Endpoints added by the component scripts

| Endpoint | Payload | Response read | Source |
|---|---|---|---|
| `crm.newentity.counter.panel/ajax.php?action=GET_NEW_ENTITY_IDS` | `ACTION, LAST_ENTITY_ID, ENTITY_TYPE_ID, CATEGORY_ID` | `DATA.NEW_ENTITY_COUNT` | §9.4 |
| `crm.newentity.counter.panel/ajax.php?action=GET_LAST_ENTITY_ID` | `ACTION, ENTITY_TYPE_ID` | `DATA.LAST_ENTITY_ID` | §9.4 |
| D7 `crm.counter.list` | `entityTypeId, extras[CATEGORY_ID], withExcludeUsers` | `data` = `{<code>: n}` | §9.5 |
| `runComponentAction bitrix:crm.dedupe.autosearch` `merge` / `setExecInterval` / `getStatistic` | `mergeId` / `interval` / none; `mode=class`, `signedParameters` | `data.MERGE_ID, STATUS` / none / `data.conflictsCount` | §9.6 |
| `runComponentAction bitrix:crm.deal_category.panel` `getComponent` | `params` | `data.html` | §9.3 (not on this page) |
| `BX.userOptions.save("crm", "crm-counter-filter-last-preset-1-0", …)` | saved preset JSON | none | §9.5 |
| Pull `onPullEvent-main` / `user_counter` | per-site counter map | none | §9.5 |
| Pull `crm` / `dedupe.autosearch.startMerge`, `dedupe.autosearch.mergeComplete` | `entityTypeId, status, progressData` / `data.{SUCCESS_COUNT, CONFLICT_COUNT}` | none | §9.6 |
| localStorage `BX.Crm.onCrmEntityAutosearchStartMerge`, `…MergeStatusNotify` | `{entityTypeId, instanceId, status?}` | none | §9.6 |


## 10. Captured traffic (observed, not inferred)

**How it was captured:** a read-only CDP listener was attached to the lead-list tab, following its slider iframes and workers. It recorded 3,066 requests and 25 Pull WebSocket frames while the four actions were performed. Static assets (scripts, CSS, images, fonts) are left out below. Payload and response shapes are given as **keys and types**, plus the values of control fields such as `ACTION` and status codes. Field values that hold personal data are not reproduced. The capture tool also replaced any long run of digits with `<phone>`, which hit some IDs and `bxrand` values; those IDs are shown as `<n>` / `UF_CRM_*` here.

**Limit on Pull frames:** the capture cut each WebSocket frame at 3,000 base64 characters. Large frames were therefore cut short: `tasks/task_add`, `crm/timeline_item_action` on `CRM_TIMELINE_LEAD_612` and `CRM_TIMELINE_DEAL_4504`, and `crm/ITEMUPDATED_DEAL_4504`. For these, the module, command and TAG were read from the start of the frame, but the inner `params` keys listed below are partial, or taken from the same command's complete frame on another tag.

What was actually done in the browser, in order:
1. Opened lead 612 from the list.
2. Added a task from the lead card.
3. Opened the deals kanban (pipeline 98), created deal 4504 there, added a to-do to it, and dragged it to a new stage.
4. Went back to the lead list and created lead 614.

### 10.1 Open a lead (from the list)

| # | Request | Shape |
|---|---|---|
| 1 | `GET /crm/lead/details/612/?IFRAME=Y&IFRAME_TYPE=SIDE_SLIDER` (Document) | slider iframe, server-rendered entity editor and timeline |
| 2 | `POST /bitrix/components/bitrix/crm.timeline/ajax.php?&site=s1&sessid=…` (form) | req `{ACTION:"GET_HISTORY_ITEMS", PARAMS[GUID], PARAMS[OWNER_TYPE_ID]:1, PARAMS[OWNER_ID], PARAMS[NAVIGATION][OFFSET_TIMESTAMP], PARAMS[NAVIGATION][OFFSET_ID]}` → `{HISTORY_ITEMS:[…], HISTORY_NAVIGATION:{OFFSET_TIMESTAMP, OFFSET_ID}}` |
| 3 | `POST /bitrix/tools/uf.php` (form) ×n | renders user fields for view: req `FIELDS[n][USER_TYPE_ID, ENTITY_ID, ENTITY_VALUE_ID, FIELD, MULTIPLE, MANDATORY, SETTINGS[…], SIGNATURE, VALUE]`, `FORM`, `CONTEXT`, `mode:"main.view"`, `lang`, `tpl`, `tpls`, `sessid` → `{FIELD:{UF_CRM_*:{HTML, FIELD:{…}}}, ERROR:[], ASSET:[…]}` |
| 4 | `POST /bitrix/services/main/ajax.php?e=…&action=main.bitrix.main.controller.loadext.resolveextensions` | lazy-loading of JS extensions (`ui.viewer`, `bizproc.workflow.timeline`, …) |

The editor data is **embedded in the slider HTML**: no separate "load lead" request is made when the card opens. Opening the card from the list sends no request to the list itself.

### 10.2 Add a task (from the lead card)

The new task card (Tasks v2) is used. **It does not go through `BX.CrmActivityEditor` or `crm.activity.editor/ajax.php`**, and nothing from §8 fired.

| # | Request | Shape |
|---|---|---|
| 1 | `GET /bitrix/js/tasks/v2/application/task-card/src/skeleton-full.html` (fetch) | card skeleton |
| 2 | `POST …ajax.php?context=tasks-card&action=ui.entityselector.load` (JSON, `X-Bitrix-Csrf-Token`) | req `{dialog:{id, context, entities:[{id, options, searchable, dynamicLoad, dynamicSearch, filters, substituteEntityId, fillRecentItems}], preselectedItems:[[type, id]], recentItemsLimit, clearUnavailableItems}}` → `{status, data:{dialog:{id, items:[…]}}}` |
| 3 | **`POST …ajax.php?action=tasks.v2.Task.add`** (JSON) | req `{task:{id:<client temp id>, title:"CRM: Lead #612", description, creator, responsible, deadlineTs, needsControl, startPlanTs, endPlanTs, fileIds, checklist, parent, group, priority, status, accomplices, auditors, tags, crmItemIds:["L_612"], allowsChangeDeadline, matchesWorkTime, requireResult, userFields, …}}` → `{status:"success", data:{id:<task id>, …full task…}}` |
| 4 | `POST …ajax.php?action=tasks.v2.Task.CRM.Item.list` | req `{task:{id, crmItemIds:[…]}}` → `{status, data:[{id:"L_612", entityId, type, typeName, title, link, linkedEntityId, linkedEntityType}], errors}` |
| 5 | `tasks.v2.Task.View.User.count`, `im.v2.Chat.load`, `im.v2.Chat.Message.read` | task chat and counters (not CRM) |
| 6 | `GET /_analytics/?st[tool]=tasks&st[event]=click_create` / `task_create` (`c_section=crm`, `c_sub_section=lead`) | analytics beacons |
| 7 | `POST /bitrix/components/bitrix/crm.lead.details/ajax.php?sessid=…` (form) | **editor refresh**: `{ACTION:"LOAD", ENABLE_REQUIRED_USER_FIELD_CHECK, ACTION_ENTITY_TYPE:"L", ACTION_ENTITY_ID:"612", PARAMS[PATH_TO_PRODUCT_SHOW, PATH_TO_USER_PROFILE, NAME_TEMPLATE, CATEGORY_ID, CLIENT_CONTACTS_WINDOW]}` → (`application/x-javascript`, JSON body) `{ENTITY_ID, ENTITY_DATA:{ID, TITLE, …about 90 lead fields…, ASSIGNED_BY, CREATED_BY, UTM_*}, …}` |
| 8 | after the slider closed: `POST crm.newentity.counter.panel/ajax.php?…&action=GET_LAST_ENTITY_ID` with `{ACTION:"GET_LAST_ENTITY_ID", ENTITY_TYPE_ID:"1"}` → `{'DATA':{'LAST_ENTITY_ID':'612'}}` (single-quoted JSON-like JS), **then** `GET /crm/lead/category/0/?sessid=…&internal=true&grid_id=CRM_LEAD_LIST_V12&grid_action=showpage&bxajaxid=<uid>` with headers `X-Ajax-Grid-UID: <uid>`, `X-Ajax-Grid-Req: {"action":"showpage"}`, `Bx-ajax: true` → HTML | the list reload of §3.2, and the counter reset of §9.4 that it triggers through `Grid::beforeRequest` |

Pull frames received: `tasks/task_add`, `tasks/task_view`, `tasks/user_counter`, and `crm/timeline_item_action` with `{TAG:"CRM_TIMELINE_LEAD_612", action:"add", id:"ACTIVITY_<n>", item:{layout, type, id, payload, timestamp, sort, languageId, targetUsersList, canBeReloaded, color}, stream}`. The task appears in the lead timeline as an activity pushed by Pull; the timeline is not polled.

### 10.3 Move a deal to a new stage (kanban, pipeline 98)

This was done on the deal **kanban**, not the lead list, so it exercised `crm.kanban`. That component is outside the lead-list scope of §1–9. A stage move on the lead list itself (§2.6, `list.ajax.php` `SAVE_PROGRESS`) was **not** exercised.

| # | Request | Shape |
|---|---|---|
| 1 | `GET /crm/deal/kanban/category/98/`, then `?bxrand=` with `BX-ACTION-TYPE: get_dynamic` | composite page, same pattern as the list (§2.1) |
| 2 | Deal create: `GET /crm/deal/details/0/?st[…]` (slider), then `POST /bitrix/components/bitrix/crm.deal.details/ajax.php?sessid=…` (**multipart**) | fields `EDITOR_CONFIG_ID:"deal_details_c_98"`, `INITIAL_DATA`, `CLIENT_DATA`, `ASSIGNED_BY_ID`, `UF_CRM_*`, `PARAMS[…]` → `{ENTITY_ID:"4504", ENTITY_DATA:{ID, TITLE, TYPE_ID, STAGE_ID, …}}`. Followed by `crm.controller.item.recentlyused.getlist` (`{entityTypeId, categoryId, expandEntityTypeId, isMyCompany}` → `{data:[{id, type, title, module, subTitle, actions, links:{show}, attributes:{phone?, email?}}]}`) |
| 3 | To-do on the deal: **`POST …ajax.php?action=crm.activity.todo.add`** (form; analytics `st[…]` in the query string) | `{ownerTypeId:2, ownerId:4504, title, description, responsibleId, deadline:"dd/mm/yyyy hh:mm:ss am", settings[n][id, active], pingOffsets[n], colorId, isCalendarSectionChanged}` → `{status:"success", data:{id}, errors:[]}` |
| 4 | Board load and refresh: `POST /bitrix/components/bitrix/crm.kanban/ajax.old.php?action=get` | `{action:"get", entity_type, entity_id[n], force, onlyItems, filterPresetId, filterFields[FIND, TITLE, OPPORTUNITY_*, CLOSEDATE_*, STAGE_SEMANTIC_ID[n]], extra[CATEGORY_ID], extra[ANALYTICS][c_section, c_sub_section], viewMode, version:"2", entityPath, sessid}` → `{columns:[], items:[{id, columnId:"C98:NEW", data:{id, name, link, columnId, price, price_formatted, …}}]}` |
| 5 | **Stage change:** `POST /bitrix/components/bitrix/crm.kanban/ajax.old.php?action=status` | `{action:"status", entity_id:<deal>, prev_entity_id:<card above, or 0>, status:"C98:PREPARATION", eventId, extra[CATEGORY_ID], extra[ANALYTICS][…], entity_type, viewMode, version:"2", entityPath, sessid}` → `{isShouldUpdateCard, statusResults:[{id, success}], last_id, systemFieldFilterHint, customFields:[…]}` |
| 6 | then `action=get` again (the card is now in `C98:PREPARATION`), `crm.counter.list` `{entityTypeId:2, extras[DEAL_CATEGORY_ID], withExcludeUsers}` → `{data:{crm_deal_c98_incomingchannel, …_current, …_all, crm_deal_all, …_excl, crm_all_no_orders}}`, and `GET /_analytics/?…event=entity_change_stage&type=deal&c_sub_section=kanban` | |

Pull frames received: `crm/timeline_deal_add` (`{ID, HISTORY_ITEM:{…}, TAG:"CRM_TIMELINE_DEAL"}`), `crm/timeline_item_action` on `CRM_TIMELINE_DEAL_4504` (to-do, then stage-change items), `crm/ITEMUPDATED_DEAL_4504` (`{eventName:"ITEMUPDATED", item:{id, data:{…card…}}}`, which keeps other open kanbans in sync), and `main/user_counter` (`{s1:{<counter code>:n}, ex:{…}}`, the feed for §9.5).

### 10.4 Create a lead (from the list toolbar)

| # | Request | Shape |
|---|---|---|
| 1 | `GET /crm/lead/details/0/?st[tool]=crm&st[c_section]=lead_section&st[c_sub_section]=list&st[c_element]=create_button&…` (slider) | empty editor |
| 2 | `crm.controller.item.recentlyused.getlist` ×2 (`entityTypeId:1`), `uf.php` (`mode:"main.edit"`), `GET /bitrix/js/main/phonenumber/metadata.json` | client selector, user-field editors, phone formatting |
| 3 | `POST /bitrix/tools/uf.php` with `{action:"validate", FIELDS[n][ENTITY_ID, FIELD, ENTITY_VALUE_ID, VALUE], mode:"main.edit", …}` → `{FIELD:[], ERROR:[], ASSET:[]}` | required user-field check before saving |
| 4 | **`POST /bitrix/components/bitrix/crm.lead.details/ajax.php?sessid=…`** (**multipart/form-data**) | `ACTION:"SAVE"`, `ACTION_ENTITY_TYPE:"L"`, `ACTION_ENTITY_ID:""` (empty = create), `ENABLE_REQUIRED_USER_FIELD_CHECK:"Y"`, `EDITOR_CONFIG_ID:"lead_details"`, `TITLE`, `STATUS_ID:"NEW"`, `HONORIFIC`, `NAME`, `LAST_NAME`, `CLIENT_DATA` (JSON), `PHONE[n0][VALUE, VALUE_COUNTRY_CODE, VALUE_TYPE]`, `EMAIL[n0][VALUE, VALUE_TYPE]`, `ADDRESS`, `SOURCE_ID`, `SOURCE_DESCRIPTION`, `OPENED:"Y"`, `ASSIGNED_BY_ID`, `COMMENTS`, `IS_MANUAL_OPPORTUNITY`, `LEAD_PRODUCT_DATA`, `LEAD_PRODUCT_DATA_SETTINGS`, `UF_CRM_*` (plus `_formatted` / `_manual_edit` for address-type fields), `PARAMS[…]`, `ANALYTICS[tool, category, event, type, c_section, c_sub_section, c_element, p1]` → `{ENTITY_ID:"614", ENTITY_DATA:{…same ~90 fields as LOAD…}}` |
| 5 | `GET /crm/lead/details/614/?IFRAME=Y&IFRAME_TYPE=SIDE_SLIDER` | the slider switches to the saved lead |
| 6 | `GET_LAST_ENTITY_ID` → `'614'`, then `GET /crm/lead/list/?…&grid_action=showpage&bxajaxid=<uid>` | list reload; the new lead appears and the counter baseline moves to 614 |

Pull frames received: `crm/timeline_lead_add` `{ID:614, HISTORY_ITEM:{ID, TYPE_ID, TYPE_CATEGORY_ID, CREATED, AUTHOR_ID, ASSOCIATED_ENTITY_*, COMMENT, SOURCE_ID, TITLE, AUTHOR, CREATED_SERVER}, TAG:"CRM_TIMELINE_LEAD"}`. This is the exact command the new-lead banner (§9.4) listens for. It **did not** lead to `GET_NEW_ENTITY_IDS`, because the grid reload in step 6 came first and cancelled the 60-second timer, as the code says it should.

### 10.5 What the traffic confirms and corrects

| Claim in §1–9 | Traffic |
|---|---|
| Grid refresh = `BX.Grid.Data.request` on the base URL with `internal=true&grid_id&grid_action`, headers `X-Ajax-Grid-UID` / `X-Ajax-Grid-Req`, HTML reply (§3.2) | **Confirmed.** For `showpage` it is a **GET** with no body, and `bxajaxid=<uid>` is in the URL. The base URL follows the page: `/crm/lead/category/0/` or `/crm/lead/list/` |
| New-lead banner: Pull `crm/timeline_lead_add` on tag `CRM_TIMELINE_LEAD`, reset by `GET_LAST_ENTITY_ID` on grid reload (§3.6, §9.4) | **Confirmed** (Pull frame and request seen). The reply is single-quoted pseudo-JSON served as `application/x-javascript` |
| `crm.lead.details/ajax.php` used for `PREPARE_EDITOR_HTML` (§2.0, §4.3) | **Incomplete:** the same endpoint also handles `ACTION=LOAD` (editor refresh, url-encoded) and `ACTION=SAVE` (create/update, **multipart**). §4.3 is updated below |
| "My items" counters fed by Pull `main/user_counter` (§9.5) | **Confirmed.** The payload is `{s1:{code:n}, ex:{…}}`; the panel reads the `SITE_ID` key (`s1`) |
| Tasks created through `CrmActivityEditor` (`GET_TASK`, `crm.activity.editor/ajax.php`) (§8) | **Not what this portal does.** The lead card uses the Tasks v2 card and `tasks.v2.Task.add`, a D7 JSON call with `crmItemIds:["L_<id>"]`. The `crm.activity.editor` code path is legacy and wasn't hit |
| To-dos | `crm.activity.todo.add` (D7), not the activity editor or planner |
| Stage change | Seen only on the deal **kanban** (`crm.kanban/ajax.old.php?action=status`). The list's `SAVE_PROGRESS` remains code-derived only |
| Not seen: | `list.ajax.php` (any action), `crm.api.autorun.*`, `crm.api.filter.*`, `crm.lead.show/ajax.php?action=convert`, `main.ui.grid/settings.ajax.php`, `crm.activity.editor/ajax.php`. None of the four actions uses them; they remain code-derived |

## 11. Captured traffic, second session (observed, not inferred)

**How it was captured:** the same kind of read-only CDP listener as §10. It was attached to the lead-list tab (`/crm/lead/category/0/`) and the IM shared worker, and followed slider iframes and workers. It recorded 3,739 requests (52 XHR, 6 documents; the rest were scripts, CSS and images) and 29 Pull WebSocket frames over about 7 minutes. Static assets are left out below. As in §10, payloads and responses are given as **keys and types**, plus the values of control fields (`ACTION`, stage IDs, entity type IDs, status codes). Field values that hold personal data are not reproduced.

**Pull frames this time are complete.** Frames were not cut short, and the largest was 71 KB base64. They are binary (`binaryMode=true`): protobuf envelopes, each holding one or more JSON messages `{module_id, command, params, extra}`, decoded here from the raw bytes. **Every open slider opens its own Pull socket** (`wss://rtc-v2-us1.bitrix24.com/subws2/?CHANNEL_ID&binaryMode&hostname&revision`, plus `mid` when it resumes) and closes it when the slider closes. Messages therefore arrive once per open socket: the 29 frames hold about 12 distinct batches. A socket opened with `mid` replays the batch it missed (seen at 311.7 s and 312.6 s, when the deal slider opened).

What was actually done in the browser, in order (from the traffic):
1. Opened lead 612 from the list and changed its stage twice from the **card's** stage bar (`UC_PZQT96`, then `UC_M9DC5L`), then closed the card.
2. Sorted the lead list 5 times: a user-field column asc/desc, then `SOURCE_ID` asc/desc/asc.
3. Reopened lead 612 and **converted** it (Convert button in the card) into contact + company + deal (pipeline 96). The company step bound an existing company (74). A new contact (1786) was filled in and saved, the deal (4506) was created by the server, and a to-do was added to the deal from the deal card's prompt.
4. Opened lead 614 and opened the converter's "select existing contact/company" selector. **Nothing was saved:** the capture ends with the selector load.

### 11.1 Change a lead's stage (from the card's stage bar)

| # | Request | Shape |
|---|---|---|
| 1 | `GET /crm/lead/details/612/?IFRAME=Y&IFRAME_TYPE=SIDE_SLIDER`, `uf.php` (`main.view`), `loadext.resolveextensions` (`ui.viewer`, `bizproc.workflow.timeline`), `crm.timeline/ajax.php` `GET_HISTORY_ITEMS` | card open, same as §10.1 |
| 2 | **`POST /bitrix/components/bitrix/crm.lead.list/list.ajax.php?sessid=…`** (form, `Bx-ajax: true`), sent **from the slider iframe** (Referer `/crm/lead/details/612/…`) | `{ID:612, ACTION:"SAVE_PROGRESS", VALUE:"UC_PZQT96", TYPE:"LEAD", EVENT_ID:<random>, sessid}` → (`application/x-javascript`) `{'TYPE':'LEAD','ID':'612','VALUE':'UC_PZQT96'}` (single-quoted pseudo-JSON) |
| 3 | `POST crm.lead.details/ajax.php` `ACTION=LOAD` | editor refresh after the change, same shape as §10.2 #7 |
| 4 | second change: same as #2 and #3 with `VALUE:"UC_M9DC5L"` (the same `EVENT_ID` is reused within the card) | |
| 5 | after the card closed: `GET_LAST_ENTITY_ID`, then `GET /crm/lead/category/0/?…&grid_action=showpage&bxajaxid=<uid>` | list reload (§3.2, §9.4) |

No `CHECK_ERRORS` / `PREPARE_EDITOR_HTML` round trip: neither stage required extra fields.

Pull frames received (per change): `crm/timeline_item_action` on `CRM_TIMELINE_LEAD_612` with `action:"add"` and item types `Modification`, `BizprocWorkflowStarted` and `BizprocWorkflowCompleted` (an automation rule runs on each stage change), then `crm/ITEMUPDATED_LEAD_612` `{eventName:"ITEMUPDATED", item:{id, data:{id, name, link, columnId:"UC_PZQT96", price, price_formatted, date, categoryId:0, sort, lastActivity}, rawData:{…234 keys: STATUS_ID, FM, UF_CRM_*, UTM_*, CONTACT_IDS, …}}}`. `rawData` is the whole lead row; `columnId` = `STATUS_ID`.

### 11.2 Sort the lead list

| # | Request | Shape |
|---|---|---|
| 1 | `POST /bitrix/components/bitrix/main.ui.grid/settings.ajax.php?GRID_ID=CRM_LEAD_LIST_V12&bxajaxid=<uid>&action=setSort` (form) | `{by:"UF_CRM_*" \| "source_id", order:"asc" \| "desc"}` → (`application/json`) `{views:{default:{name, columns, sort_by, sort_order, page_size, saved_filter, custom_names:{UF_CRM_*}, columns_sizes:{expand, columns, resized}, sticked_columns:[], last_sort_by, last_sort_order}}, filters:[], current_view}`, the full grid user options after saving |
| 2 | `POST crm.newentity.counter.panel/ajax.php?…&action=GET_LAST_ENTITY_ID` | the counter reset fired by `Grid::beforeRequest` (§9.4), on **every** sort |
| 3 | `GET /crm/lead/category/0/?sessid=…&internal=true&grid_id=CRM_LEAD_LIST_V12&grid_action=sort&by=<field>&order=<asc\|desc>&bxajaxid=<uid>` with `X-Ajax-Grid-UID: <uid>`, `X-Ajax-Grid-Req: {"action":"sort"}`, `Bx-ajax: true` | → `text/html` (an `arAjaxPageData` script block plus the grid HTML) |

Order is always save-then-fetch: `setSort` persists first, and the grid request carries `by`/`order` in the URL as well. `by` is lowercase for system fields (`source_id`) and kept as is for user fields. No Pull traffic.

### 11.3 Convert a lead (Convert button in the card) and add a to-do to the new deal

| # | Request | Shape |
|---|---|---|
| 1 | `POST …ajax.php?action=crm.conversion.getDstCategoryList` (form, `X-Bitrix-Csrf-Token`) | `{entityTypeId:2}` → `{status:"success", data:{categories:[{id, name, sort, entityTypeId, isDefault, originId, originatorId} ×41]}}` (deal pipeline picker, §2.16) |
| 2 | **`POST /bitrix/components/bitrix/crm.lead.show/ajax.php?action=convert&sessid=…&contact=Y&company=Y&deal=Y`** (form) | `{MODE:"CONVERT", ENTITY_ID:612, ENABLE_SYNCHRONIZATION:"N", ENABLE_REDIRECT_TO_SHOW:"Y", CONFIG[contact\|company\|deal][entityTypeId, title, initData, active:"Y", enableSync:"Y"], CONFIG[deal][initData][categoryId]:96, CONTEXT:"undefined", ANALYTICS[c_section:"lead_section", c_sub_section:"details", c_element:"convert_button"]}` → (`application/x-javascript`) `{'DATA':{'URL':'/crm/contact/details/0/?…&conv_source_type_id=1&conv_source_id=612&lead_id=612&entityTypeId=3', 'IS_FINISHED':'N', 'RESULT':{'COMPANY':'74', 'IS_RECENT_COMPANY':true}}}` |
| 3 | `GET /crm/contact/details/0/?st[…]&conv_source_type_id=1&conv_source_id=612&lead_id=612&entityTypeId=3` (slider) | pre-filled contact editor: the step that needs user input |
| 4 | `crm.entity.renderImageInput` (`{entityTypeName:"CONTACT", entityId:0, fieldName, fieldValue}` → `{html, assets:{css, js, string}}`), `crm.controller.item.recentlyused.getlist` (`{entityTypeId:3, categoryId:0, expandEntityTypeId:4, isMyCompany}`), `uf.php` (`main.edit`), `phonenumber/metadata.json`, `crm.company.show/ajax.php` `{ACTION:"GET_CLIENT_INFO", PARAMS[ENTITY_TYPE_NAME:"COMPANY", ENTITY_ID:74, NORMALIZE_MULTIFIELDS, ownerEntityTypeId:3, ownerEntityId:0]}` → `{'DATA':{id, type, typeName, title, url, desc, image, permissions:{canUpdate}, advancedInfo:{…}, …}}` | contact editor setup, with the company from step 2 preloaded as the client |
| 5 | `POST uf.php` `{action:"validate", …}` | required user-field check, as in §10.4 #3 |
| 6 | **`POST /bitrix/components/bitrix/crm.contact.details/ajax.php?sessid=…`** (**multipart**) | `ACTION:"SAVE"`, `ACTION_ENTITY_TYPE:"C"`, `ACTION_ENTITY_ID:""`, `ENABLE_REQUIRED_USER_FIELD_CHECK:"Y"`, `EDITOR_CONFIG_ID:"contact_details"`, `PARAMS[CONVERSION_SOURCE][entityTypeId:1, entityId:612]`, `PARAMS[LEAD_ID]:612`, `PARAMS[CATEGORY_ID]:0`, `HONORIFIC`, `NAME`, `SECOND_NAME`, `BIRTHDATE`, `POST`, `PHONE[n0][…]`, `EMAIL[n0][…]`, `WEB[n0][…]`, `IM[n0][…]`, `CLIENT_DATA`, `TYPE_ID`, `SOURCE_ID`, `SOURCE_DESCRIPTION`, `OPENED:"Y"`, `EXPORT:"N"`, `ASSIGNED_BY_ID`, `OBSERVER_IDS`, `COMMENTS`, `UF_CRM_*`, `ANALYTICS[tool:"crm", category:"entity_operations", event:"entity_convert", type:"contact", p2:"from_lead", c_element:"convert_button", …]` → `{ENTITY_ID:"1786", REDIRECT_URL:"/crm/deal/details/4506/?…st[type]=deal&st[p2]=from_lead", OPEN_IN_NEW_SLIDE:false, EVENT_PARAMS:{name:"onCrmEntityConvert", args:{entityTypeId:"1", entityTypeName:"LEAD", entityId:"612"}}}` |
| 7 | `GET /crm/deal/details/4506/?…` (the contact slider navigates to the new deal), plus a reload of the lead 612 slider and the list (`GET_LAST_ENTITY_ID` + `grid_action=showpage`) | `onCrmEntityConvert` handling |
| 8 | lead 612 slider: `crm.lead.details/ajax.php` `ACTION=LOAD`, then `POST …ajax.php?action=crm.timeline.item.load` `{activityIds:["ACTIVITY_<n>", …], ownerTypeId:1, ownerId:612}` → `{status:"success", data:[]}`, then `GET_HISTORY_ITEMS` | lead card refresh |
| 9 | To-do on the deal: **`POST …ajax.php?action=crm.activity.todo.add`** with `st[c_section]=deal_section&st[c_sub_section]=notification_popup&st[c_element]=create_button` in the query | `{ownerTypeId:2, ownerId:4506, title, description, responsibleId, deadline:"dd/mm/yyyy hh:mm:ss am", settings[n][id:calendar\|client\|link\|file\|address, active], pingOffsets[n], colorId:"default", isCalendarSectionChanged}` → `{status:"success", data:{id}, errors:[]}`. Same call as §10.3 #3, sent here from the to-do prompt the new deal card shows |
| 10 | after the deal slider closed: `GET_LAST_ENTITY_ID` + `grid_action=showpage` | list reload |

**The deal is not saved by a request of its own.** The conversion runs server-side as a wizard: `action=convert` handles the steps that need no input (it bound the recently used company 74) and returns `IS_FINISHED:'N'` plus the URL of the first step that needs input (the contact). Saving the contact with `PARAMS[CONVERSION_SOURCE]` resumes the wizard, which creates the deal and returns it as `REDIRECT_URL`. No `crm.deal.details/ajax.php` call was made. `CONTEXT` is sent as the literal string `"undefined"`, and `ORIGIN_URL` (§7, `CrmEntityConverter#startRequest`) was **not** sent.

Pull frames received:
- `crm/timeline_contact_add` `{ID:1786, HISTORY_ITEM:{ID, TYPE_ID:2, TYPE_CATEGORY_ID, CREATED, AUTHOR_ID, ASSOCIATED_ENTITY_ID, ASSOCIATED_ENTITY_TYPE_ID:3, ASSOCIATED_ENTITY_CLASS_NAME, COMMENT, SOURCE_ID, TITLE, BASE:{CAPTION, ENTITY_INFO}, AUTHOR:{FORMATTED_NAME, SHOW_URL}, CREATED_SERVER}, TAG:"CRM_TIMELINE_CONTACT"}`, and `crm/timeline_deal_add` with the same shape for deal 4506 (`TAG:"CRM_TIMELINE_DEAL"`).
- On `CRM_TIMELINE_LEAD_612`: the lead's open tasks are **closed by the conversion**. Two task activities were moved, but only one `tasks/task_update` appeared in the batch. For each task activity there is `update` on its `TasksTaskCreation` item, `update` on `ACTIVITY_<n>` (`Activity:TasksTask`, stream `scheduled`), then `action:"move"` with `params:{fromStream:"scheduled", fromId:"ACTIVITY_<n>"}` into stream `history`, plus a `TasksTaskModification` item. Alongside: `tasks/task_update` `{TASK_ID, USER_ID, BEFORE:{STATUS:2, GROUP_ID}, AFTER:{STATUS:5, GROUP_ID}, …}` (2 = pending, 5 = completed), `tasks/comment_add`, `im/chatAvatar`, `im/messageChat` (task chat), `tasks/user_counter`, `tasks/user_efficiency_counter`.
- Then `Modification`, `BizprocWorkflowStarted`/`Completed` and **`Conversion`** items on the lead timeline, `crm/ITEMUPDATED_LEAD_612` with `columnId:"CONVERTED"`, and `main/user_counter` ×2 `{s1:{crm_lead_c0_incomingchannel_excl:n}, ex:{…}}` / `{s1:{crm_lead_c0_current_excl:n}, ex:{…}}` (feeds §9.5).
- For the to-do: `crm/timeline_item_action` on `CRM_TIMELINE_DEAL_4506`, first `add ACTIVITY_<n>` (`Activity:ToDo`, stream `scheduled`, `payload:{ownerTypeId, ownerId, id}`), then `add TodoCreated` (stream `history`), then `crm/ITEMUPDATED_DEAL_4506` (`columnId:"C96:NEW"`, `categoryId:96`, `rawData` with 863 keys).

### 11.4 Open another lead and start a conversion into existing entities (not completed)

| # | Request | Shape |
|---|---|---|
| 1 | `GET /crm/lead/details/614/?IFRAME=Y&IFRAME_TYPE=SIDE_SLIDER`, `uf.php`, `loadext.resolveextensions` | card open (no `GET_HISTORY_ITEMS` this time) |
| 2 | `POST …ajax.php?context=crm.converter.entity-selector.3-4&action=ui.entityselector.load` (JSON) | req `{dialog:{id:"ui-selector-<rand>", context, entities:[{id:"contact", options:{showTab, excludeMyCompany}, searchable, dynamicLoad, dynamicSearch, filters:[], substituteEntityId, fillRecentItems}, {id:"company", …}], preselectedItems:[], recentItemsLimit, clearUnavailableItems}}` → `{status, data:{dialog:{id, items:[{id, entityId, title, subtitle, linkTitle, customData, tabs, avatar, link, contextSort, globalSort} ×40], tabs:[{id:"CONTACT", …}, {id:"COMPANY", …}], entities, recentItems:[[type, id] ×40]}}}` |

The context `crm.converter.entity-selector.3-4` names the target entity types (3 = contact, 4 = company). The capture ends here, with no `action=convert` for lead 614.

### 11.5 What the traffic confirms and corrects

| Claim in §1–10 | Traffic |
|---|---|
| Stage change = `BX.CrmProgressControl._save` → `list.ajax.php` `{ACTION:"SAVE_PROGRESS", VALUE, TYPE:"LEAD", ID}` (§2.6, §3.5) | **Confirmed**, including the live `serviceUrl` in §2.6. It also sends `EVENT_ID` (random, reused within a page). The reply is single-quoted pseudo-JSON echoing `{TYPE, ID, VALUE}`. It was seen **from the card's stage bar**: the details page uses the same control and endpoint as the list row. §10.5 "`SAVE_PROGRESS` remains code-derived only" no longer holds |
| Grid sort: `setSort` saves user options, then the grid request (§3.4) | **Confirmed.** `settings.ajax.php?action=setSort` `{by, order}` returns the whole options object. Then a GET with `grid_action=sort&by&order` and `X-Ajax-Grid-Req: {"action":"sort"}`. Each sort also triggers `GET_LAST_ENTITY_ID` |
| Single-lead conversion → `crm.lead.show/ajax.php?action=convert`, `MODE=CONVERT`, `ENTITY_ID`, `ENABLE_SYNCHRONIZATION`, `CONFIG`, `CONTEXT`, `ORIGIN_URL` (§2.0, §4.3, §7) | **Confirmed, with corrections:** `CONFIG` is keyed by entity name (`contact`, `company`, `deal`), each `{entityTypeId, title, initData, active, enableSync}`, with the deal pipeline in `CONFIG[deal][initData][categoryId]`. Also sent: `ENABLE_REDIRECT_TO_SHOW` and `ANALYTICS[…]`. `ORIGIN_URL` was absent and `CONTEXT` was `"undefined"`. The query string carries `contact=Y&company=Y&deal=Y` |
| `crm.conversion.getDstCategoryList` (§2.16, §4.1) | **Confirmed**: `{entityTypeId:2}` → `{categories:[…]}` |
| Conversion finishes via `Crm.EntityConverter.Converted` / localStorage `onCrmEntityConvert` (§5, §7) | **Partly seen.** The server returns `EVENT_PARAMS:{name:"onCrmEntityConvert", args:{entityTypeId, entityTypeName, entityId}}` in the contact SAVE reply, and the list and lead card reload right after. The JS event itself is not visible on the network |
| Conversion is a multi-step wizard (`IS_FINISHED`, `REQUIRED_ACTION`) (§7) | **Confirmed** `IS_FINISHED:'N'` + `URL` of the next step. The final step is the target entity's own `SAVE` with `PARAMS[CONVERSION_SOURCE]`; the remaining entities (deal) are then created server-side. `REQUIRED_ACTION` (`SYNCHRONIZE` / `CORRECT`) did not come up |
| Converting a lead closes its open tasks | **New:** seen as Pull `tasks/task_update` (STATUS 2→5) and `timeline_item_action` `move` from `scheduled` to `history` |
| Stage changes run automation | **New:** each lead stage change and the conversion produced `BizprocWorkflowStarted` / `BizprocWorkflowCompleted` timeline items |
| §10's Pull frames were cut at 3,000 base64 characters | Fixed here: frames are complete. **Each open slider holds its own Pull socket**, so a message arrives once per open slider plus once on the page. New sockets resume with `mid` and replay missed messages |
| Not seen in this session: | `list.ajax.php` other than `SAVE_PROGRESS` (batch conversion, `GET_ROW_COUNT`, `DELETE`), `CHECK_ERRORS` / `PREPARE_EDITOR_HTML`, `crm.api.autorun.*`, `crm.api.filter.*`, `main.ui.filter/settings.ajax.php`, `crm.activity.editor/ajax.php`. These remain code-derived |
