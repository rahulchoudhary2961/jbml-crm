'use client';

import { useState } from 'react';
import { Button } from '@/components/ui';
import { can, useAccess } from '@/lib/access';
import { useCustomFields } from '@/lib/custom-fields';
import { SellerSelect } from './SellerSelect';
import { SheetImport, type SheetColumn } from './SheetImport';

const columnsFor = (kind: 'quote' | 'invoice'): SheetColumn[] => [
  { key: 'number', names: kind === 'quote' ? ['Number', 'Quote number', 'Quote no', 'Estimate number'] : ['Number', 'Invoice number', 'Invoice no', 'Bill no'], example: 'OLD-101' },
  { key: 'date', names: kind === 'quote' ? ['Date', 'Quote date'] : ['Date', 'Invoice date'], example: '01-12-2026' },
  { key: 'due_date', names: kind === 'quote' ? ['Valid until', 'Expiry date'] : ['Due date', 'Pay by'], example: '31-12-2026' },
  { key: 'contact', names: ['Contact', 'Customer', 'Customer name', 'Contact name'], example: 'Ravi Gupta' },
  { key: 'phone', names: ['Phone', 'Mobile', 'Phone number'], example: '98765 01234' },
  { key: 'email', names: ['Email', 'Email address'], example: 'ravi@gupta.in' },
  { key: 'company', names: ['Company', 'Company name', 'Firm'], example: '' },
  { key: 'gstin', names: ['GSTIN', 'GST number'], example: '' },
  { key: 'item', names: ['Item', 'Product', 'Description', 'Item name'], example: 'Raw silk' },
  { key: 'quantity', names: ['Quantity', 'Qty'], example: '20' },
  { key: 'unit', names: ['Unit', 'UOM'], example: 'metre' },
  { key: 'price', names: ['Rate', 'Price', 'Unit price', 'Rate (₹)'], example: '1200' },
  { key: 'gst', names: ['GST %', 'GST', 'GST rate', 'Tax'], example: '5' },
  { key: 'hsn', names: ['HSN/SAC', 'HSN', 'SAC'], example: '5007' },
  { key: 'notes', names: ['Notes', 'Comments'], example: '' },
  { key: 'seller', names: ['My company', 'Seller', 'Our company'], example: '' },
  { key: 'owner', names: ['Owner', 'Responsible', 'Salesperson'], example: '' },
];
const NEEDS = ['item'];

/** The Import button of the quotes and invoices list with its dialog (CRM-34, CRM-39), for people whose role may import them. */
export function ImportDocuments({ kind, onAdded }: { kind: 'quote' | 'invoice'; onAdded: (message: string) => void }) {
  const access = useAccess();
  const [open, setOpen] = useState(false);
  if (!access || !can(access, kind, 'import') || !can(access, kind, 'add')) return null;
  return (
    <>
      <Button onClick={() => setOpen(true)}>Import</Button>
      {open && <Dialog kind={kind} onClose={() => setOpen(false)} onAdded={onAdded} />}
    </>
  );
}

function Dialog({ kind, onClose, onAdded }: { kind: 'quote' | 'invoice'; onClose: () => void; onAdded: (message: string) => void }) {
  const fields = useCustomFields(kind);
  const [create, setCreate] = useState(true);
  const [seller, setSeller] = useState<string | null | undefined>(undefined);
  return (
    <SheetImport
      title={`Import ${kind}s`}
      noun={kind}
      path="/invoices/import"
      columns={columnsFor(kind)}
      needs={NEEDS}
      custom={fields}
      hints={[
        `One row is one item. Rows with the same number become one ${kind}.`,
        `Every ${kind} starts as a draft and gets your own next number; the number in the file is kept with it.`,
        'The customer is found by phone, email or GSTIN; without them, by name.',
        `Dates look like 31-12-2026. Payments are not brought in. Up to 500 ${kind}s at a time.`,
      ]}
      skipLabel={`Leave out ${kind}s whose number was imported before`}
      leftOut="a document with this number was imported before"
      body={{ kind, create_clients: create, own_company_id: seller }}
      onClose={onClose}
      onAdded={onAdded}
    >
      <SellerSelect value={seller} onChange={setSeller} hint={`Issues every ${kind} whose “My company” cell is empty. The cell takes a company’s name or its number prefix.`} />
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={create} onChange={(e) => setCreate(e.target.checked)} />
        Add contacts and companies that are not here yet
      </label>
    </SheetImport>
  );
}
