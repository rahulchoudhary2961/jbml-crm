import { canSee, type FieldDef as CustomDef } from '../custom-fields/custom-fields.service.js';
import type { FieldDef } from './catalogue.js';

type Row = Pick<CustomDef, 'code' | 'label' | 'type' | 'options' | 'visible_to'>;

/** How each kind of custom field is compared and typed in: rules (CRM-44) and workflows (CRM-46) treat both kinds of field alike. */
const TYPES: Record<CustomDef['type'], FieldDef['type']> = {
  text: 'text', url: 'text', address: 'text', record: 'text', number: 'number', money: 'money', date: 'date', datetime: 'datetime',
  boolean: 'bool', person: 'person', list: 'select', multilist: 'list',
};

/** A company's custom fields as catalogue fields ("custom.<code>"). With a person, the fields kept private from them are left out. */
export function customFields(defs: Row[], userId?: string): FieldDef[] {
  return defs
    .filter((d) => userId === undefined || canSee(d, userId))
    .map((d) => ({
      key: `custom.${d.code}`,
      label: d.label,
      type: TYPES[d.type],
      // A link to a record is chosen on the record itself.
      editable: d.type !== 'record',
      ...(d.type === 'list' || d.type === 'multilist' ? { options: d.options.map((o) => ({ id: o.code, name: o.label })) } : {}),
    }));
}

/** The catalogue's name for one record type's fields (CRM-47): the same as its custom fields' entity. */
export const typeFields = (recordTypeId: string) => `type:${recordTypeId}`;
