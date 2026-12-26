'use client';

import { useState } from 'react';
import { Button, Labeled, fieldClass } from '@/components/ui';
import { can, useAccess } from '@/lib/access';
import { useCustomFields } from '@/lib/custom-fields';
import type { Pipeline } from '@/lib/deals';
import { SheetImport, type SheetColumn } from './SheetImport';

/** The first name of each is the heading our own export uses, where it has one. */
const COLUMNS: SheetColumn[] = [
  { key: 'name', names: ['Deal', 'Deal name', 'Name', 'Title', 'Opportunity'], example: 'Gupta Traders order' },
  { key: 'pipeline', names: ['Pipeline'], example: '' },
  { key: 'stage', names: ['Stage', 'Deal stage'], example: '' },
  { key: 'value', names: ['Value (₹)', 'Value', 'Amount', 'Amount (₹)', 'Deal value'], example: '125000' },
  { key: 'currency', names: ['Currency'], example: 'INR' },
  { key: 'value_in_currency', names: ['Value in currency'] },
  { key: 'contact', names: ['Contact', 'Contact name', 'Person', 'Customer name'], example: 'Ravi Gupta' },
  { key: 'phone', names: ['Phone', 'Mobile', 'Phone number', 'Mobile number', 'WhatsApp'], example: '98765 01234' },
  { key: 'email', names: ['Email', 'Email address', 'E-mail'], example: 'ravi@gupta.in' },
  { key: 'company', names: ['Company', 'Company name', 'Firm', 'Organisation', 'Organization'], example: 'Gupta Traders' },
  { key: 'gstin', names: ['GSTIN', 'GST number', 'GST no'], example: '' },
  { key: 'owner', names: ['Owner', 'Responsible', 'Responsible person', 'Salesperson'], example: '' },
  { key: 'expected_close', names: ['Expected close', 'Expected close date', 'Close date'], example: '31-12-2027' },
  { key: 'win', names: ['Win %', 'Probability', 'Win probability'] },
  { key: 'source', names: ['Source', 'Deal source'], example: 'Trade fair' },
  { key: 'deal_type', names: ['Type', 'Deal type'] },
  { key: 'description', names: ['Description', 'Notes', 'Comments'] },
  { key: 'status', names: ['Status'], example: 'Open' },
  { key: 'lost_reason', names: ['Lost reason'] },
  { key: 'created', names: ['Created', 'Created on', 'Created date'] },
  { key: 'closed', names: ['Closed on', 'Closed', 'Won on', 'Lost on'] },
];
const NEEDS = ['name'];
const HINTS = [
  'Pipeline and stage go by their names. With no stage, the deal starts in the first one.',
  'The contact is found by phone or email, and the company by GSTIN; without them, by name.',
  'Owner is a colleague’s name or email. With no owner, it is you.',
  'Dates look like 31-12-2027. Status is Open, Won or Lost, and “Closed on” is the day a deal was won or lost.',
];

/**
 * The Import button of the deals list with its dialog (CRM-01, CRM-34). It shows itself only to people who may import deals; the server
 * checks the right again for each row's pipeline.
 */
export function ImportDeals({ pipelines, pipelineId, onAdded }: { pipelines: Pipeline[]; pipelineId: string; onAdded: (message: string) => void }) {
  const access = useAccess();
  const [open, setOpen] = useState(false);
  if (!access || !can(access, 'deal', 'import') || !can(access, 'deal', 'add')) return null;
  return (
    <>
      <Button onClick={() => setOpen(true)} disabled={!pipelines.length}>Import</Button>
      {open && <Dialog pipelines={pipelines.filter((p) => (p.access?.add ?? 'all') !== 'none')} pipelineId={pipelineId} onClose={() => setOpen(false)} onAdded={onAdded} />}
    </>
  );
}

function Dialog({ pipelines, pipelineId, onClose, onAdded }: { pipelines: Pipeline[]; pipelineId: string; onClose: () => void; onAdded: (message: string) => void }) {
  const fields = useCustomFields('deal');
  const [pipeline, setPipeline] = useState(pipelines.some((p) => p.id === pipelineId) ? pipelineId : (pipelines[0]?.id ?? ''));
  const [create, setCreate] = useState(true);
  return (
    <SheetImport
      title="Import deals"
      noun="deal"
      path="/deals/import"
      columns={COLUMNS}
      needs={NEEDS}
      custom={fields}
      hints={HINTS}
      skipLabel="Leave out deals that are already here (the same name for the same contact and company)"
      leftOut="the deal is already here"
      body={{ pipeline_id: pipeline, create_clients: create }}
      onClose={onClose}
      onAdded={onAdded}
    >
      {pipelines.length > 1 && (
        <Labeled label="Pipeline for rows that do not name one">
          <select className={fieldClass} value={pipeline} onChange={(e) => setPipeline(e.target.value)}>
            {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Labeled>
      )}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={create} onChange={(e) => setCreate(e.target.checked)} />
        Add contacts and companies that are not here yet
      </label>
    </SheetImport>
  );
}
