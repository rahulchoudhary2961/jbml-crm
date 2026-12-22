'use client';

import { useState } from 'react';
import { Button, Labeled, Modal, fieldClass } from '@/components/ui';
import { useCustomFieldNodes } from '@/components/crm/CustomFieldInputs';
import { LayoutFields } from '@/components/crm/LayoutFields';
import { api } from '@/lib/api';
import { customPayload, useCustomFields } from '@/lib/custom-fields';
import { parseRupees } from '@/lib/deals';
import { typeEntity, type RecordType } from '@/lib/record-types';
import { useOnce } from '@/lib/use-once';
import type { Person } from '@/lib/tasks';

export interface ItemValues {
  title: string;
  stage_id: string;
  owner_id: string;
  /** Rupees as typed; '' leaves the amount to follow the products. */
  amount: string;
  visible_to_all: boolean;
}

/**
 * The form of an item of a company's own record type (CRM-47): its standard fields and the type's custom fields, arranged by the type's
 * form layout (the person's own, else the company's, else the built-in order). The same form for every type, so a new type needs no code.
 */
export function ItemForm({
  type,
  values,
  onValues,
  custom,
  onCustom,
  people,
  columns = 2,
  readOnly = false,
}: {
  type: RecordType;
  values: ItemValues;
  onValues: (v: ItemValues) => void;
  custom: Record<string, unknown>;
  onCustom: (v: Record<string, unknown>) => void;
  people: Person[];
  columns?: 1 | 2;
  readOnly?: boolean;
}) {
  const entity = typeEntity(type.id);
  const { nodes: customNodes, mustShow } = useCustomFieldNodes(entity, custom, onCustom, values.stage_id);
  const set = (patch: Partial<ItemValues>) => onValues({ ...values, ...patch });
  const nodes = {
    title: {
      wide: true,
      node: (
        <Labeled label="Title">
          <input required maxLength={255} disabled={readOnly} className={fieldClass} value={values.title} onChange={(e) => set({ title: e.target.value })} placeholder={`New ${type.name.toLowerCase().replace(/s$/, '')}`} />
        </Labeled>
      ),
    },
    stage: {
      node: (
        <Labeled label="Stage">
          <select className={fieldClass} disabled={readOnly} value={values.stage_id} onChange={(e) => set({ stage_id: e.target.value })}>
            {type.stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Labeled>
      ),
    },
    owner: {
      node: (
        <Labeled label="Owner">
          <select className={fieldClass} disabled={readOnly} value={values.owner_id} onChange={(e) => set({ owner_id: e.target.value })}>
            <option value="">Nobody</option>
            {people.filter((p) => p.status !== 'deactivated' || p.id === values.owner_id).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Labeled>
      ),
    },
    amount: {
      node: (
        <Labeled label={type.has_products ? 'Amount (₹, blank follows the products)' : 'Amount (₹)'}>
          <input inputMode="decimal" disabled={readOnly} className={fieldClass} value={values.amount} onChange={(e) => set({ amount: e.target.value })} placeholder={type.has_products ? 'Follows the products' : '1,50,000'} />
        </Labeled>
      ),
    },
    visible_to_all: {
      node: (
        <label className="flex h-full items-center gap-2 pt-5 text-base">
          <input type="checkbox" disabled={readOnly} checked={values.visible_to_all} onChange={(e) => set({ visible_to_all: e.target.checked })} /> Visible to everyone
        </label>
      ),
    },
  };
  return <LayoutFields entity={entity} nodes={nodes} customNodes={customNodes} mustShow={mustShow} columns={columns} />;
}

/** A new item: the type's form (layout and custom fields), and links made at the same time (from a deal's tab, for example). */
export function NewItemDialog({ type, people, links = [], onClose, onCreated }: { type: RecordType; people: Person[]; links?: { kind: string; id: string }[]; onClose: () => void; onCreated: (id: string) => void }) {
  const me = typeof window !== 'undefined' ? localStorage.getItem('userId') ?? '' : '';
  const [values, setValues] = useState<ItemValues>({ title: '', stage_id: type.stages[0]?.id ?? '', owner_id: me, amount: '', visible_to_all: true });
  const [custom, setCustom] = useState<Record<string, unknown>>({});
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const fields = useCustomFields(typeEntity(type.id));
  const save = async () => {
    setError('');
    try {
      const r = await api<{ id: string }>(`/record-types/${type.id}/items`, {
        method: 'POST',
        body: {
          title: values.title,
          stage_id: values.stage_id,
          owner_id: values.owner_id || null,
          visible_to_all: values.visible_to_all,
          ...(values.amount.trim() ? { amount_in_paise: parseRupees(values.amount) } : {}),
          custom: customPayload(fields ?? [], custom),
          links,
        },
      });
      onCreated(r.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the item');
    }
  };
  return (
    <Modal title={`New item in ${type.name}`} onClose={onClose} wide>
      <form onSubmit={(e) => { e.preventDefault(); void once(save); }} className="flex flex-col gap-3">
        <ItemForm type={type} values={values} onValues={setValues} custom={custom} onCustom={setCustom} people={people} />
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy}>Add item</Button>
        </div>
      </form>
    </Modal>
  );
}
