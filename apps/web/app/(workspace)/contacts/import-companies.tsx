'use client';

import { SheetImport, type SheetColumn } from '@/components/crm/SheetImport';
import { useMemo } from 'react';
import { useCustomFields } from '@/lib/custom-fields';
import { detailSheetColumns, useDetailTemplates } from '@/lib/detail-templates';

const COLUMNS: SheetColumn[] = [
  { key: 'name', names: ['Company', 'Company name', 'Name', 'Firm', 'Organisation', 'Organization'], example: 'Gupta Traders' },
  { key: 'gstin', names: ['GSTIN', 'GST number', 'GST no'], example: '27AAPFU0939F1ZV' },
  { key: 'pan', names: ['PAN'] },
  { key: 'state', names: ['State code', 'State'], example: 'Maharashtra' },
  { key: 'industry', names: ['Industry'], example: 'Textiles' },
  { key: 'company_type', names: ['Type', 'Company type'], example: 'Customer' },
  { key: 'company_size', names: ['Size', 'Company size', 'Employees'] },
  { key: 'phone', names: ['Phone', 'Phone number', 'Mobile'], example: '022 2345 6789' },
  { key: 'other_phones', names: ['Other phones', 'Phone 2', 'Mobile 2'] },
  { key: 'email', names: ['Email', 'Email address', 'E-mail'], example: 'accounts@gupta.in' },
  { key: 'other_emails', names: ['Other emails', 'Email 2'] },
  { key: 'website', names: ['Website', 'Web'], example: 'gupta.in' },
  { key: 'billing_address', names: ['Billing address', 'Address'], example: '12 MG Road, Pune' },
  { key: 'shipping_address', names: ['Shipping address', 'Delivery address'] },
  { key: 'owner', names: ['Owner', 'Responsible', 'Responsible person'], example: '' },
];
const NEEDS = ['name'];
const OURS = ['People', 'Created'];
const HINTS = [
  'The state is a name or its GST code; a GSTIN fills in the state and PAN by itself.',
  'Several phones or emails go in one cell, with a semicolon between them.',
  'Owner is a colleague’s name or email. With no owner, it is you.',
];

/** Adds companies from an Excel or CSV file (CRM-08, CRM-34). The file made by Export can be brought in again as it is. */
export function ImportCompanies({ onClose, onAdded }: { onClose: () => void; onAdded: (message: string) => void }) {
  const fields = useCustomFields('company');
  const { data, error } = useDetailTemplates();
  const columns = useMemo(() => [...COLUMNS, ...detailSheetColumns(data, 'company', [...COLUMNS.flatMap((c) => c.names), ...OURS])], [data]);
  const hints = error ? [...HINTS, 'The legal details could not load, so their columns are left out. Close this and open it again to bring them in.'] : [...HINTS, 'Legal details go in columns named like “Details: CIN”. “Kind of client” is the name of a detail template; left empty, the one that fits is used. A client’s further details go in “Details 2: Set name”, “Details 2: Set GSTIN” and so on, as our export writes them.'];
  return (
    <SheetImport
      title="Import companies"
      noun="company"
      nouns="companies"
      path="/companies/import"
      columns={columns}
      needs={NEEDS}
      custom={data || error ? fields : null}
      ours={OURS}
      hints={hints}
      skipLabel="Leave out companies that are already here (the same GSTIN or the same name)"
      leftOut="the company is already here"
      onClose={onClose}
      onAdded={onAdded}
    />
  );
}
