import { defOf, type AutoEntity, type FieldDef } from './catalogue.js';
import type { Conditions } from './conditions.js';

type Rule = { kind: 'rule' | 'trigger'; type: string; settings: Record<string, any>; conditions: unknown; timing: unknown };
const WHAT: Record<AutoEntity, string> = { lead: 'leads', deal: 'deals', quote: 'quotes', invoice: 'invoices', item: 'this record type' };
const filled = (v: unknown) => !(v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length));

/**
 * Why a rule cannot go to another kind of record (CRM-44: copying rules between leads, deals, documents and record types), in words, or
 * null. Stages, fields and templates belong to one kind of record: a rule that names one would do nothing there, or something else.
 * What a rule needs in general (its settings filled in, conditions on known fields) is checked when it is saved.
 */
export function cannotGo(rule: Rule, to: AutoEntity, fields: FieldDef[]): string | null {
  const def = defOf(rule.kind, rule.type);
  if (!def) return 'it is not in the catalogue';
  if (!def.entities.includes(to)) return `it is not available for ${WHAT[to]}`;
  const has = (k: string) => fields.some((f) => f.key === k);
  for (const s of def.settings) {
    const v = rule.settings[s.key];
    if (!filled(v)) continue;
    if ((s.type === 'stage' && !rule.settings.pipeline_id) || s.type === 'stages') return `it names stages (“${s.label}”), and ${WHAT[to]} has others`.replace(/(leads|deals|quotes|invoices) has/, '$1 have');
    if (s.type === 'template') return 'its template is for another kind of record';
    if (s.type === 'field' && ([v].flat() as unknown[]).some((k) => !has(String(k)))) return 'it watches a field that is not there';
    if (s.type === 'fields' && rule.type === 'modify_item' && Object.keys(v as object).some((k) => !fields.find((f) => f.key === k)?.editable)) return 'it changes a field that is not there';
  }
  const text = JSON.stringify([rule.settings, rule.conditions]);
  for (const m of text.matchAll(/\{\{\s*record\.(custom\.[A-Za-z0-9_-]+|[A-Za-z0-9_-]+)/g)) if (m[1] !== 'id' && !has(m[1])) return 'it reads a field that is not there';
  if (to === 'item' && /\{\{\s*(contact|company)\./.test(text)) return 'it reads the contact or company, which these records do not have';
  if (((rule.conditions ?? []) as Conditions).flat().some((c) => fields.find((f) => f.key === c.field)?.type === 'stage')) return 'it has a condition on the stage';
  return null;
}
