/** Which requests go into the activity log (ADM-10), and in what words. The route is the controller's pattern, not the address. */
export type Entry = { category: 'admin' | 'export' | 'view'; action: string; detail?: string | null; recordType?: string; recordId?: string };

type Req = { method: string; route: string; params: Record<string, string>; query: Record<string, unknown>; body: any };

const EXPORTS: [RegExp, (r: Req) => string][] = [
  [/^\/exports\/:kind$/, (r) => r.params.kind],
  [/^\/products\/export$/, () => 'products'],
  [/^\/tasks\/export$/, () => 'tasks'],
  [/^\/record-types\/:id\/export$/, () => 'items'],
  [/^\/workflows\/:id\/export$/, () => 'workflow'],
  [/^\/activity-log\/export$/, () => 'activity log'],
];

const VIEWS: Record<string, string> = {
  '/leads/:id': 'lead',
  '/deals/:id/timeline': 'deal',
  '/contacts/:id': 'contact',
  '/companies/:id': 'company',
};

/** Settings and user management, by how the route starts. */
const ADMIN: [RegExp, string][] = [
  [/^\/company$/, 'company profile'],
  [/^\/team\b/, 'users'],
  [/^\/access\b/, 'roles and permissions'],
  [/^\/departments\b/, 'departments'],
  [/^\/crm-settings\b/, 'CRM settings'],
  [/^\/activity-log\/settings$/, 'activity log settings'],
  [/^\/custom-fields\b/, 'custom fields'],
  [/^\/form-layouts\b/, 'form layouts'],
  [/^\/lead-stages\b/, 'lead stages'],
  [/^\/document-stages\b/, 'document stages'],
  [/^\/deals\/(pipelines|stages|lost-stages)\b/, 'pipelines and stages'],
  [/^\/crm-lists\b/, 'dropdown lists'],
  [/^\/currencies\b/, 'currencies'],
  [/^\/units\b/, 'units'],
  [/^\/documents\/admin\b/, 'document settings'],
  [/^\/email-templates\b/, 'email templates'],
  [/^\/web-forms\b/, 'web forms'],
  [/^\/lead-forms\b/, 'web forms'],
  [/^\/assignment-rules\b/, 'lead assignment'],
  [/^\/automation\b/, 'automation'],
  [/^\/workflows(\/:id)?(\/(publish|enable|disable|import|copy))?$/, 'workflows'],
  [/^\/task-settings\b/, 'task settings'],
  [/^\/channels\b/, 'channels'],
  [/^\/record-types(\/:id)?(\/(stages|fields)\b.*)?$/, 'record types'],
  [/^\/crm-exceptions\b/, 'exceptions list'],
  [/^\/recycle-bin\b/, 'recycle bin'],
];

const VERBS: Record<string, string> = { POST: 'Added to or ran', PUT: 'Changed', PATCH: 'Changed', DELETE: 'Removed from' };
/** A name worth showing, never the whole request: bodies can hold passwords and tokens. */
const named = (body: any) => ['name', 'label', 'title', 'email'].map((k) => body?.[k]).find((v) => typeof v === 'string' && v.trim())?.trim().slice(0, 200) ?? null;

export function entryFor(r: Req): Entry | null {
  if (r.method === 'GET') {
    const out = EXPORTS.find(([re]) => re.test(r.route));
    if (out) {
      const what = out[1](r);
      const format = typeof r.query.format === 'string' ? ` (${r.query.format})` : '';
      return { category: 'export', action: `Exported ${what}`.slice(0, 200), detail: format.trim() || null };
    }
    const type = VIEWS[r.route];
    return type ? { category: 'view', action: `Viewed a ${type}`, recordType: type, recordId: r.params.id } : null;
  }
  const area = ADMIN.find(([re]) => re.test(r.route))?.[1];
  return area ? { category: 'admin', action: `${VERBS[r.method] ?? 'Changed'} ${area}`, detail: named(r.body) } : null;
}
