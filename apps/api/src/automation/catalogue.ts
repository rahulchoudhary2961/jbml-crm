/**
 * Every rule and trigger in Bitrix24's catalogue (CRM-44, CRM-45, CRM-36), with Bitrix24's names and groups. What can run now is
 * "ready"; what waits on a provider (email, SMS, WhatsApp, calls, e-signature, payment links, ads) is listed and cannot be added.
 *
 * "item" (CRM-47) is a company's own record type: a rule or trigger sits on one type's stage exactly as one sits on a lead stage
 * or a deal pipeline's stage (see automation_rules.pipeline_id, which for an item holds that type's id — 113). The rules that act
 * on a *chosen* type from any other entity's chain (spa_create/edit/get/delete, below) are separate from this: those are the ones
 * that used to say "Coming with custom record types".
 */
export const ENTITIES = ['lead', 'deal', 'quote', 'invoice', 'item'] as const;
export type AutoEntity = (typeof ENTITIES)[number];
const ALL: AutoEntity[] = ['lead', 'deal', 'quote', 'invoice'];
const ALL_ITEMS: AutoEntity[] = ['lead', 'deal', 'quote', 'invoice', 'item'];
const SALES: AutoEntity[] = ['deal', 'quote', 'invoice'];
const LD: AutoEntity[] = ['lead', 'deal'];

export type SettingType =
  | 'text' | 'textarea' | 'number' | 'money' | 'person' | 'people' | 'stage' | 'stages' | 'pipeline' | 'select' | 'bool' | 'fields'
  | 'product' | 'seller' | 'template' | 'form' | 'field' | 'date_offset' | 'record_type' | 'item_field'
  /** One of the company's variables; a value for the variable chosen in "variable_id"; a number typed in or read from somewhere. */
  | 'variable' | 'variable_value' | 'operand';
export type Setting = {
  key: string;
  label: string;
  type: SettingType;
  required?: boolean;
  options?: { value: string; label: string }[];
  hint?: string;
  default?: unknown;
};
export type Status = 'ready' | 'provider' | 'coming' | 'unavailable';
export type Def = {
  type: string;
  kind: 'rule' | 'trigger';
  group: string;
  label: string;
  entities: AutoEntity[];
  status: Status;
  note?: string;
  settings: Setting[];
  /** What the rule hands to later rules as {{result.<rule id>.<key>}}. */
  returns?: string[];
  /** It only reads something for the rules after it, and does nothing by itself. */
  helper?: boolean;
};

const opt = (...pairs: [string, string][]) => pairs.map(([value, label]) => ({ value, label }));
const PROVIDER = 'Needs a provider';
const people = (key = 'to', label = 'To'): Setting => ({ key, label, type: 'people', required: true, hint: 'People, or “owner” for the record’s owner' });

const R = (type: string, group: string, label: string, entities: AutoEntity[], settings: Setting[] = [], more: Partial<Def> = {}): Def => ({
  type, kind: 'rule', group, label, entities, status: 'ready', settings, ...more,
});
const P = (type: string, group: string, label: string, entities: AutoEntity[] = ALL): Def => ({ type, kind: 'rule', group, label, entities, status: 'provider', note: PROVIDER, settings: [] });

export const RULES: Def[] = [
  // Customer communication: every one sends through a provider.
  P('send_email', 'Customer communication', 'Send email to customer'),
  P('send_sms', 'Customer communication', 'Send SMS to customer'),
  P('send_whatsapp', 'Customer communication', 'Send WhatsApp message'),
  P('open_channel_message', 'Customer communication', 'Send a message to Open Channel'),
  P('make_call', 'Customer communication', 'Make a call'),
  P('invite_messenger', 'Customer communication', 'Invite customer to messenger'),

  // Employee alerts.
  R('notify', 'Employee alerts', 'Add notification', ALL_ITEMS, [people(), { key: 'text', label: 'Message', type: 'textarea', required: true }]),
  R('comment', 'Employee alerts', 'Add comment to item', ALL_ITEMS, [{ key: 'text', label: 'Comment', type: 'textarea', required: true }]),
  R('feed_post', 'Employee alerts', 'Add post (feed)', ALL, [], { status: 'unavailable', note: 'Not available yet: there is no feed yet' }),
  R('group_chat_create', 'Employee alerts', 'Create group chat', ALL, [{ key: 'name', label: 'Chat name', type: 'text', required: true }, people('members', 'Members')], { returns: ['chat_id'] }),
  R('group_chat_add', 'Employee alerts', 'Add members to group chat', ALL, [{ key: 'chat_id', label: 'Chat', type: 'text', required: true, hint: 'A chat made by an earlier rule: {{result.<rule>.chat_id}}' }, people('members', 'Members')]),
  R('group_chat_send', 'Employee alerts', 'Send message to group chat', ALL, [{ key: 'chat_id', label: 'Chat', type: 'text', required: true, hint: 'A chat made by an earlier rule: {{result.<rule>.chat_id}}' }, { key: 'text', label: 'Message', type: 'textarea', required: true }]),
  R('direct_message', 'Employee alerts', 'Send message to direct chat', ALL, [{ key: 'to', label: 'To', type: 'person', required: true }, { key: 'text', label: 'Message', type: 'textarea', required: true }]),
  P('email_employee', 'Employee alerts', 'Send email'),
  P('sms_employee', 'Employee alerts', 'Send SMS to employee'),

  // Repeat sales.
  R('repeat_lead', 'Repeat sales', 'Create repeat lead', LD, [
    { key: 'name', label: 'Lead name', type: 'text', default: 'Repeat: {{record.name}}' },
    { key: 'owner', label: 'Owner', type: 'person', hint: 'Empty: the record’s owner' },
  ], { returns: ['lead_id'] }),
  R('copy_deal', 'Repeat sales', 'Copy deal', ['deal'], [
    { key: 'name', label: 'Deal name', type: 'text', default: '{{record.name}} (Copy)' },
    { key: 'pipeline_id', label: 'Pipeline', type: 'pipeline', hint: 'Empty: the same pipeline. The deal goes to its first stage.' },
    { key: 'owner', label: 'Owner', type: 'person', hint: 'Empty: the record’s owner' },
    { key: 'copy_timeline', label: 'Copy the timeline', type: 'bool', default: false },
  ], { returns: ['deal_id'] }),
  ...(['plan_activity', 'schedule_call', 'schedule_meeting'] as const).map((type) =>
    R(type, 'Repeat sales', type === 'plan_activity' ? 'Plan activity' : type === 'schedule_call' ? 'Schedule a call' : 'Schedule a meeting', ALL, [
      ...(type === 'plan_activity' ? [{ key: 'kind', label: 'Type', type: 'select' as const, options: opt(['call', 'Call'], ['meeting', 'Meeting'], ['todo', 'To-do']), default: 'todo' }] : []),
      { key: 'subject', label: 'Subject', type: 'text', required: true, default: type === 'schedule_meeting' ? 'Meeting' : 'Contact customer' },
      { key: 'description', label: 'Description', type: 'textarea' },
      { key: 'due_in', label: 'Due in', type: 'date_offset', default: { amount: 1, unit: 'days' }, hint: 'From when the rule runs' },
      { key: 'responsible', label: 'Responsible', type: 'person', hint: 'Empty: the record’s owner' },
      { key: 'auto_complete', label: 'Complete it when the stage changes', type: 'bool', default: true },
      { key: 'add_to_calendar', label: 'Add to the calendar', type: 'bool', default: type !== 'plan_activity' },
    ], { returns: ['activity_id'] })
  ),

  // Manage items.
  R('modify_item', 'Manage items', 'Modify item', ALL_ITEMS, [
    { key: 'fields', label: 'Fields', type: 'fields', required: true },
    { key: 'mode', label: 'Fields with many values', type: 'select', options: opt(['replace', 'Replace'], ['append', 'Append']), default: 'replace' },
  ]),
  R('change_observers', 'Manage items', 'Change observers', ['lead', 'deal', 'invoice', 'item'], [
    { key: 'action', label: 'Action', type: 'select', options: opt(['add', 'Add'], ['remove', 'Remove'], ['replace', 'Replace']), default: 'add' },
    people('people', 'People'),
  ]),
  R('change_responsible', 'Manage items', 'Change responsible person', ALL_ITEMS, [
    people('people', 'People'),
    { key: 'mode', label: 'Pick', type: 'select', options: opt(['in_order', 'In order'], ['random', 'At random'], ['first_available', 'First available']), default: 'in_order' },
    { key: 'skip_absent', label: 'Skip people who are away', type: 'bool', default: true },
    { key: 'skip_off_work', label: 'Skip people who are off work (outside working hours)', type: 'bool', default: false },
  ], { returns: ['owner_id'] }),
  R('change_stage', 'Manage items', 'Change stage', ALL_ITEMS, [{ key: 'stage', label: 'Stage', type: 'stage', required: true }]),
  R('change_pipeline', 'Manage items', 'Change pipeline', ['deal'], [
    { key: 'pipeline_id', label: 'Pipeline', type: 'pipeline', required: true },
    { key: 'stage', label: 'Stage', type: 'stage', hint: 'Empty: the pipeline’s first stage' },
  ]),
  R('tunnel', 'Manage items', 'Tunnel to another pipeline', ['deal'], [
    { key: 'pipeline_id', label: 'Pipeline', type: 'pipeline', required: true },
    { key: 'stage', label: 'Stage', type: 'stage', hint: 'Empty: the pipeline’s first stage' },
    { key: 'mode', label: 'The deal', type: 'select', options: opt(['copy', 'is copied there'], ['move', 'moves there']), default: 'copy' },
    { key: 'name', label: 'Name of the copy', type: 'text', hint: 'Empty: the deal’s own name. Not used when the deal moves' },
    { key: 'owner', label: 'Responsible for the copy', type: 'person' },
  ], { returns: ['deal_id'] }),
  R('delete_item', 'Manage items', 'Delete item', ALL_ITEMS, [], { note: 'Goes to the recycle bin' }),
  R('create_item', 'Manage items', 'Create CRM item', ALL, [
    { key: 'entity', label: 'Item', type: 'select', options: opt(['lead', 'Lead'], ['deal', 'Deal'], ['contact', 'Contact'], ['company', 'Company']), default: 'deal' },
    { key: 'name', label: 'Name', type: 'text', required: true, default: '{{record.name}}' },
    { key: 'pipeline_id', label: 'Pipeline (deals)', type: 'pipeline' },
    { key: 'owner', label: 'Owner', type: 'person', hint: 'Empty: the record’s owner' },
    { key: 'link_client', label: 'Link the same client', type: 'bool', default: true },
  ], { returns: ['id'] }),
  R('create_from_source', 'Manage items', 'Create using source', LD, [
    { key: 'make', label: 'Make', type: 'select', options: opt(['convert', 'Convert the lead (contact, company, deal)'], ['quote', 'A quote from the deal'], ['invoice', 'An invoice from the deal']) },
    { key: 'pipeline_id', label: 'Deal pipeline', type: 'pipeline', hint: 'For converting a lead. Empty: the default pipeline' },
    { key: 'seller', label: 'My company', type: 'seller', hint: 'For a quote or an invoice: which of your companies issues it' },
    { key: 'keep_activities', label: 'Don’t close the lead’s activities after conversion', type: 'bool', default: false },
  ], { returns: ['deal_id', 'contact_id', 'company_id', 'quote_id', 'invoice_id'] }),
  R('add_event', 'Manage items', 'Add CRM event', ALL, [
    { key: 'type', label: 'Type', type: 'select', options: opt(['note', 'Information'], ['call', 'Phone call'], ['email', 'Email sent']), default: 'note' },
    { key: 'text', label: 'Text', type: 'textarea', required: true },
  ], { note: 'Written as the person the rule acts as' }),
  R('create_contact_for_lead', 'Manage items', 'Create contact for lead', ['lead'], [], { returns: ['contact_id'] }),
  R('end_tasks', 'Manage items', 'End tasks created in chosen stages', ALL, [{ key: 'stages', label: 'Stages', type: 'stages', required: true }]),
  R('create_task', 'Manage items', 'Create task', ALL_ITEMS, [
    { key: 'title', label: 'Title', type: 'text', required: true },
    { key: 'description', label: 'Description', type: 'textarea' },
    { key: 'responsible', label: 'Responsible', type: 'person', hint: 'Empty: the record’s owner' },
    { key: 'due_in', label: 'Deadline in', type: 'date_offset', default: { amount: 1, unit: 'days' } },
  ], { returns: ['task_id'] }),

  // Customer information.
  R('modify_contact', 'Customer information', 'Modify contact', ALL, [{ key: 'fields', label: 'Contact fields', type: 'fields', required: true }]),
  R('modify_company', 'Customer information', 'Modify company', ALL, [{ key: 'fields', label: 'Company fields', type: 'fields', required: true }], { note: 'The first linked company' }),
  R('add_to_exceptions', 'Customer information', 'Add customer to exceptions', LD, [{ key: 'comment', label: 'Comment', type: 'text' }], { note: 'The record stays' }),
  R('modify_details', 'Customer information', 'Modify details', ALL, [{ key: 'fields', label: 'Details (GSTIN, PAN, addresses)', type: 'fields', required: true }]),
  R('get_details', 'Customer information', 'Get details values', ALL, [], { returns: ['gstin', 'pan', 'state_code', 'billing_address', 'shipping_address'], helper: true }),

  // Products.
  R('add_product', 'Products', 'Add a product item', SALES, [
    { key: 'product_id', label: 'Product', type: 'product', required: true },
    { key: 'quantity', label: 'Quantity', type: 'number', default: 1 },
    { key: 'price', label: 'Price (empty: the catalogue price)', type: 'money' },
  ]),
  R('copy_products', 'Products', 'Copy or move product items', SALES, [
    { key: 'to', label: 'To', type: 'select', options: opt(['deal', 'The linked deal'], ['quote', 'The newest quote of the deal'], ['record', 'A record from an earlier rule']), default: 'deal' },
    { key: 'record_id', label: 'Record (from an earlier rule)', type: 'text', hint: '{{result.<rule>.deal_id}}' },
    { key: 'mode', label: 'Copy or move', type: 'select', options: opt(['copy', 'Copy'], ['move', 'Move']), default: 'copy' },
  ]),
  R('get_product_info', 'Products', 'Get product item information', SALES, [], { returns: ['count', 'total', 'names'], helper: true }),
  R('delete_products', 'Products', 'Delete product items', SALES, [{ key: 'product_id', label: 'Only this product (empty: all)', type: 'product' }]),

  // Paperwork.
  R('create_document', 'Paperwork', 'Create document', SALES, [{ key: 'template_key', label: 'Template', type: 'template', required: true }, { key: 'public_link', label: 'Turn on the public link', type: 'bool', default: false }], { returns: ['document_id', 'public_link'] }),
  P('esign', 'Paperwork', 'Submit document for signing', SALES),

  // Flow and data.
  R('pause', 'Flow and data', 'Pause', ALL, [], { note: 'Set how long in “When”; the rules after it wait' }),
  R('wait_lead_stage', 'Flow and data', 'Wait for lead stage', ['lead'], [{ key: 'stages', label: 'Stages', type: 'stages' }, { key: 'any_final', label: 'Or any final stage', type: 'bool', default: false }]),
  R('wait_deal_stage', 'Flow and data', 'Wait for deal stage', ['deal'], [{ key: 'stages', label: 'Stages', type: 'stages' }, { key: 'any_final', label: 'Or any final stage', type: 'bool', default: false }]),
  R('edit_variable', 'Flow and data', 'Edit variable', ALL_ITEMS, [
    { key: 'variable_id', label: 'Variable', type: 'variable', required: true },
    { key: 'value', label: 'New value', type: 'variable_value', hint: 'Left empty, the variable is emptied' },
  ], { returns: ['new_value'] }),
  R('math', 'Flow and data', 'Math operations', ALL_ITEMS, [
    { key: 'variable_id', label: 'Save the result in', type: 'variable', required: true, hint: 'A variable that holds one number or amount' },
    { key: 'first', label: 'First number', type: 'operand', required: true },
    { key: 'op', label: 'Operation', type: 'select', required: true, options: opt(['add', '+ add'], ['subtract', '− subtract'], ['multiply', '× multiply'], ['divide', '÷ divide']), default: 'add' },
    { key: 'second', label: 'Second number', type: 'operand', required: true, hint: 'Amounts count in rupees' },
  ], { returns: ['new_value'] }),
  R('get_crm_data', 'Flow and data', 'Get CRM data', ALL, [
    { key: 'entity', label: 'Items', type: 'select', options: opt(['lead', 'Leads'], ['deal', 'Deals'], ['contact', 'Contacts'], ['company', 'Companies']), default: 'deal' },
    { key: 'field', label: 'Where field', type: 'text', hint: 'For example owner_id or source' },
    { key: 'value', label: 'Equals', type: 'text' },
  ], { returns: ['count', 'total_value'], helper: true }),
  R('get_item_info', 'Flow and data', 'Get CRM item information', ALL, [
    { key: 'entity', label: 'Item', type: 'select', options: opt(['lead', 'Lead'], ['deal', 'Deal'], ['contact', 'Contact'], ['company', 'Company']), default: 'contact' },
    { key: 'field', label: 'Where field', type: 'text', required: true },
    { key: 'value', label: 'Equals', type: 'text', required: true },
  ], { returns: ['id', 'name', 'owner_id'], note: 'The first match', helper: true }),
  R('get_payment_info', 'Flow and data', 'Get payment information', ['deal', 'invoice'], [], { returns: ['amount_total', 'amount_paid', 'amount_left', 'last_paid_on', 'last_method'], note: 'For a deal, all its invoices together', helper: true }),
  R('get_task_info', 'Flow and data', 'Get task information', ALL, [
    { key: 'which', label: 'Task', type: 'select', options: opt(['last', 'The newest one of this record'], ['first', 'The oldest one of this record']), default: 'last' },
  ], { returns: ['id', 'title', 'status', 'responsible', 'deadline', 'finished_on'], helper: true }),
  R('get_employee_info', 'Flow and data', 'Get employee information', ALL_ITEMS, [
    { key: 'person', label: 'Employee', type: 'person', hint: 'Empty: the record’s owner' },
  ], { returns: ['id', 'name', 'email', 'role'], helper: true }),
  R('generate_code', 'Flow and data', 'Generate code', ALL_ITEMS, [
    { key: 'length', label: 'Length', type: 'number', required: true, default: 6, hint: '4 to 20' },
    { key: 'signs', label: 'Made of', type: 'select', options: opt(['digits', 'Digits'], ['mixed', 'Digits and capital letters']), default: 'digits' },
  ], { returns: ['code'], note: 'For example a coupon or a pick-up code', helper: true }),
  P('pause_until_reply', 'Flow and data', 'Pause until the customer replies'),

  // Payments and ads.
  P('payment_link', 'Payments', 'Create payment link', SALES),
  P('auto_payment', 'Payments', 'Process automatic payment', SALES),
  P('payment_info', 'Payments', 'Get payment information', SALES),
  P('fb_audience', 'Ads', 'Add customer to Facebook audience', LD),
  P('google_audience', 'Ads', 'Add customer to Google Ads audience', LD),

  // Custom record types (CRM-47): acting on a chosen type's item from any other entity's chain, as "Create CRM item" does for
  // lead/deal/contact/company. Ready now that custom record types exist (ItemsService).
  R('spa_create', 'Custom record types', 'Create SPA item', ALL, [
    { key: 'record_type', label: 'Record type', type: 'record_type', required: true },
    { key: 'name', label: 'Title', type: 'text', required: true, default: '{{record.name}}' },
    { key: 'fields', label: 'Fields', type: 'fields' },
    { key: 'owner', label: 'Owner', type: 'person', hint: 'Empty: the record’s owner' },
    { key: 'link_client', label: 'Link the same client', type: 'bool', default: true },
  ], { returns: ['id'] }),
  R('spa_edit', 'Custom record types', 'Edit SPA item', ALL, [
    { key: 'record_type', label: 'Record type', type: 'record_type', hint: 'Lists its fields below' },
    { key: 'item_id', label: 'Item', type: 'text', required: true, hint: 'An item made by an earlier rule: {{result.<rule>.id}}' },
    { key: 'fields', label: 'Fields', type: 'fields', required: true },
  ]),
  R('spa_get', 'Custom record types', 'Get SPA item information', ALL, [
    { key: 'record_type', label: 'Record type', type: 'record_type', required: true },
    { key: 'field', label: 'Where field', type: 'item_field', required: true },
    { key: 'value', label: 'Equals', type: 'text', required: true },
  ], { returns: ['id', 'name', 'owner_id'], note: 'The first match', helper: true }),
  R('spa_delete', 'Custom record types', 'Delete SPA item', ALL, [
    { key: 'item_id', label: 'Item', type: 'text', required: true, hint: 'An item made by an earlier rule: {{result.<rule>.id}}' },
  ], { note: 'Goes to the recycle bin' }),
];

const T = (type: string, group: string, label: string, entities: AutoEntity[], settings: Setting[] = [], more: Partial<Def> = {}): Def => ({
  type, kind: 'trigger', group, label, entities, status: 'ready', settings, ...more,
});
const TP = (type: string, group: string, label: string, entities: AutoEntity[]): Def => ({ type, kind: 'trigger', group, label, entities, status: 'provider', note: PROVIDER, settings: [] });

export const TRIGGERS: Def[] = [
  T('field_changed', 'Manage items', 'Track field value change', ALL_ITEMS, [{ key: 'fields', label: 'Fields', type: 'field', hint: 'Empty: any field' }]),
  T('owner_changed', 'Manage items', 'Track responsible person change', ALL_ITEMS),
  T('document_created', 'Paperwork', 'Track new entity', SALES, [{ key: 'template_key', label: 'Template (empty: any)', type: 'template' }], { note: 'A document made from a template' }),
  T('document_viewed', 'Paperwork', 'Track entity view', SALES, [], { note: 'The client opened a document link' }),
  TP('esign_sender', 'Paperwork', 'Watch for signing by sender', SALES),
  TP('esign_recipient', 'Paperwork', 'Watch for signing by recipient', SALES),
  TP('esign_all', 'Paperwork', 'Watch for signing by all parties', SALES),
  T('form_submitted', 'Communication', 'Track feedback form submit', LD, [{ key: 'form_id', label: 'Form (empty: any CRM form)', type: 'form' }]),
  T('chat_first_message', 'Communication', 'Track customer’s initial message', LD, [], { note: 'Website chat' }),
  T('chat_accepted', 'Communication', 'Track chat accepted event', LD, [], { note: 'Website chat' }),
  T('chat_accepted_time', 'Communication', 'Track chat accepted time', LD, [{ key: 'seconds', label: 'Accepted after more than (seconds)', type: 'number', required: true, default: 60 }], { note: 'Website chat' }),
  T('chat_message', 'Communication', 'Track customer messages', LD, [{ key: 'phrase', label: 'Exact phrase', type: 'text', required: true }], { note: 'Website chat' }),
  TP('email_viewed', 'Communication', 'Track email message view', ALL),
  TP('link_clicked', 'Communication', 'Track link clicks', ALL),
  // Our own channel (CRM-13/14/15) is the provider now, so these fire from it instead of waiting on email/telephony integration.
  T('email_incoming', 'Communication', 'Track incoming email', LD, [], { note: 'Our inbox (contact center)' }),
  TP('email_to_customer', 'Communication', 'Track email message to customer', ALL),
  T('call_outbound', 'Communication', 'Track outbound call', LD, [], { note: 'Our telephony' }),
  T('call_inbound', 'Communication', 'Track inbound call', LD, [], { note: 'Our telephony' }),
  T('call_missed', 'Communication', 'Track missed call', LD, [], { note: 'Our telephony' }),
  T('invoice_paid', 'Payments', 'Invoice paid', ['deal'], [], { note: 'An invoice of the deal is paid in full' }),
];

/** Settings every trigger has, on top of its own. */
export const TRIGGER_COMMON: Setting[] = [
  { key: 'allow_back', label: 'May move the record back to an earlier stage', type: 'bool', default: false },
];

/** A rule's settings with the catalogue's defaults for anything left out. */
export const withDefaults = (def: Def, settings: Record<string, unknown> | null | undefined): Record<string, unknown> => ({
  ...Object.fromEntries(def.settings.filter((s) => s.default !== undefined).map((s) => [s.key, s.default])),
  ...settings,
});

export const CATALOGUE = new Map<string, Def>([...RULES, ...TRIGGERS].map((d) => [`${d.kind}:${d.type}`, d]));
export const defOf = (kind: 'rule' | 'trigger', type: string) => CATALOGUE.get(`${kind}:${type}`);

/** The record fields rules and triggers can read: conditions, dates for timing, "Modify item". */
export type FieldDef = { key: string; label: string; type: 'text' | 'number' | 'money' | 'date' | 'datetime' | 'person' | 'stage' | 'select' | 'list' | 'bool'; editable?: boolean; options?: { id: string; name: string }[] };
const choices = (...ids: string[]) => ids.map((id) => ({ id, name: `${id[0].toUpperCase()}${id.slice(1).replace(/_/g, ' ')}` }));
export const FIELDS: Record<AutoEntity | 'contact' | 'company' | 'details', FieldDef[]> = {
  // A type's own custom fields differ per type: automation/custom.ts adds them to these.
  item: [
    { key: 'title', label: 'Title', type: 'text', editable: true },
    { key: 'stage_id', label: 'Stage', type: 'stage' },
    { key: 'owner_id', label: 'Owner', type: 'person' },
    { key: 'created_at', label: 'Created on', type: 'datetime' },
  ],
  lead: [
    { key: 'name', label: 'Name', type: 'text', editable: true },
    { key: 'status', label: 'Stage', type: 'stage' },
    { key: 'source', label: 'Source', type: 'text', editable: true },
    { key: 'email', label: 'Email', type: 'text', editable: true },
    { key: 'phone', label: 'Phone', type: 'text', editable: true },
    { key: 'phones', label: 'Phone numbers', type: 'list', editable: true },
    { key: 'emails', label: 'Emails', type: 'list', editable: true },
    { key: 'company_name', label: 'Company name', type: 'text', editable: true },
    { key: 'title', label: 'Designation', type: 'text', editable: true },
    { key: 'city', label: 'City', type: 'text', editable: true },
    { key: 'expected_value', label: 'Expected value', type: 'money', editable: true },
    { key: 'notes', label: 'Notes', type: 'text', editable: true },
    { key: 'owner_id', label: 'Owner', type: 'person' },
    { key: 'utm_source', label: 'UTM source', type: 'text', editable: true },
    { key: 'utm_campaign', label: 'UTM campaign', type: 'text', editable: true },
    { key: 'created_at', label: 'Created on', type: 'datetime' },
  ],
  deal: [
    { key: 'name', label: 'Name', type: 'text', editable: true },
    { key: 'stage_id', label: 'Stage', type: 'stage' },
    { key: 'value', label: 'Deal value', type: 'money', editable: true },
    { key: 'start_date', label: 'Start date', type: 'date', editable: true },
    { key: 'expected_close_date', label: 'Close date', type: 'date', editable: true },
    { key: 'win_probability', label: 'Win probability', type: 'number', editable: true },
    { key: 'source', label: 'Source', type: 'text', editable: true },
    { key: 'deal_type', label: 'Deal type', type: 'text', editable: true },
    { key: 'description', label: 'Description', type: 'text', editable: true },
    { key: 'status', label: 'Status', type: 'select', options: choices('open', 'won', 'lost') },
    { key: 'owner_id', label: 'Owner', type: 'person' },
    { key: 'created_at', label: 'Created on', type: 'datetime' },
  ],
  quote: [
    { key: 'invoice_number', label: 'Number', type: 'text' },
    { key: 'status', label: 'Status', type: 'select', options: choices('draft', 'sent', 'viewed', 'accepted', 'rejected') },
    { key: 'total_in_paise', label: 'Total', type: 'money' },
    { key: 'invoice_date', label: 'Date', type: 'date', editable: true },
    { key: 'due_date', label: 'Valid until', type: 'date', editable: true },
    { key: 'notes', label: 'Notes', type: 'text', editable: true },
    { key: 'terms_conditions', label: 'Terms', type: 'text', editable: true },
    { key: 'owner_id', label: 'Owner', type: 'person' },
    { key: 'created_at', label: 'Created on', type: 'datetime' },
  ],
  invoice: [
    { key: 'invoice_number', label: 'Number', type: 'text' },
    { key: 'status', label: 'Status', type: 'select', options: choices('draft', 'sent', 'viewed', 'paid', 'overdue', 'cancelled') },
    { key: 'payment_status', label: 'Payment', type: 'select', options: choices('unpaid', 'partial', 'paid') },
    { key: 'total_in_paise', label: 'Total', type: 'money' },
    { key: 'invoice_date', label: 'Invoice date', type: 'date', editable: true },
    { key: 'due_date', label: 'Due date', type: 'date', editable: true },
    { key: 'notes', label: 'Notes', type: 'text', editable: true },
    { key: 'terms_conditions', label: 'Terms', type: 'text', editable: true },
    { key: 'owner_id', label: 'Owner', type: 'person' },
    { key: 'created_at', label: 'Created on', type: 'datetime' },
  ],
  contact: [
    { key: 'first_name', label: 'First name', type: 'text', editable: true },
    { key: 'last_name', label: 'Last name', type: 'text', editable: true },
    { key: 'email', label: 'Email', type: 'text', editable: true },
    { key: 'phone', label: 'Phone', type: 'text', editable: true },
    { key: 'title', label: 'Designation', type: 'text', editable: true },
    { key: 'department', label: 'Department', type: 'text', editable: true },
    { key: 'source', label: 'Source', type: 'text', editable: true },
  ],
  company: [
    { key: 'name', label: 'Name', type: 'text', editable: true },
    { key: 'website', label: 'Website', type: 'text', editable: true },
    { key: 'industry', label: 'Industry', type: 'text', editable: true },
    { key: 'phone', label: 'Phone', type: 'text', editable: true },
    { key: 'email', label: 'Email', type: 'text', editable: true },
    { key: 'employee_count', label: 'Employees', type: 'number', editable: true },
  ],
  details: [
    { key: 'gstin', label: 'GSTIN', type: 'text', editable: true },
    { key: 'pan', label: 'PAN', type: 'text', editable: true },
    { key: 'state_code', label: 'State code', type: 'text', editable: true },
    { key: 'billing_address', label: 'Billing address', type: 'text', editable: true },
    { key: 'shipping_address', label: 'Shipping address', type: 'text', editable: true },
  ],
};

