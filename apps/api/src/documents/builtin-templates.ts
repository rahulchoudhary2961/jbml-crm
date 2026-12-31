/** The built-in templates. They are code, not rows, so every company has them and a release can improve them. A company copies one to change it. */
export type TemplateOptions = {
  printCompany: boolean;
  printLogo: boolean;
  bankMode: 'none' | 'default' | 'all' | 'chosen';
  bankAccountIds: string[];
  printStamp: boolean;
  printSignature: boolean;
  printQr: boolean;
  /** Your own templates only: off, or kept to some deal pipelines. */
  active?: boolean;
  pipelineIds?: string[];
  /** Prints every line, or only goods or only services. Never less than everything on an invoice. */
  itemKind?: 'all' | 'goods' | 'service';
  userIds?: string[];
  departmentIds?: string[];
};
export type Template = {
  /** 'builtin:quotation' for built-in templates, the row's id for a company template. */
  key: string;
  name: string;
  recordType: 'deal' | 'quote' | 'invoice';
  format: 'text' | 'docx';
  body: string;
  builtin: boolean;
  docxFileId: string | null;
  title: string;
} & TemplateOptions;

const PARTY = `Bill to:
{{client_name}}
{{client_address}}
GSTIN: {{client_gstin}}
{{client_details}}
Place of supply: {{place_of_supply}}`;

const FOOT = `{{notes_block}}

{{terms_block}}

{{bank_block}}

{{qr_block}}

{{signature_block}}`;

const BASE: TemplateOptions = { printCompany: true, printLogo: true, bankMode: 'default', bankAccountIds: [], printStamp: true, printSignature: true, printQr: false };

export const BUILTIN: Template[] = [
  {
    key: 'builtin:quotation',
    name: 'Quotation',
    title: 'Quotation',
    recordType: 'quote',
    format: 'text',
    builtin: true,
    docxFileId: null,
    ...BASE,
    body: `{{header_block}}

# {{document_title}}
Quotation no.: {{document_number}}
Date: {{document_date}}
Valid until: {{document_due_date}}

${PARTY}

{{items_table}}

{{gst_summary}}
Total in words: {{total_in_words}}

${FOOT}`,
  },
  {
    key: 'builtin:tax_invoice',
    name: 'Tax invoice',
    title: 'Tax invoice',
    recordType: 'invoice',
    format: 'text',
    builtin: true,
    docxFileId: null,
    ...BASE,
    printQr: true,
    body: `{{header_block}}

# {{document_title}}
Invoice no.: {{document_number}}
Date: {{document_date}}
Due date: {{document_due_date}}

${PARTY}

{{items_table}}

{{gst_summary}}
Total in words: {{total_in_words}}

${FOOT}`,
  },
  {
    key: 'builtin:proforma',
    name: 'Proforma invoice',
    title: 'Proforma invoice',
    recordType: 'deal',
    format: 'text',
    builtin: true,
    docxFileId: null,
    ...BASE,
    body: `{{header_block}}

# {{document_title}}
Reference: {{deal_title}}
Date: {{document_date}}

${PARTY}

{{items_table}}

{{gst_summary}}
Total in words: {{total_in_words}}

This is not a tax invoice. A tax invoice is issued when the order is confirmed.

${FOOT}`,
  },
  {
    key: 'builtin:proposal',
    name: 'Commercial proposal',
    title: 'Commercial proposal',
    recordType: 'deal',
    format: 'text',
    builtin: true,
    docxFileId: null,
    ...BASE,
    bankMode: 'none',
    printStamp: false,
    body: `{{header_block}}

# {{document_title}}
Proposal for: {{client_name}}
Subject: {{deal_title}}
Date: {{document_date}}
Valid until: {{document_due_date}}

Dear {{client_name}},

Thank you for your interest. We are pleased to offer the following.

{{items_table}}

{{gst_summary}}
Total in words: {{total_in_words}}

{{notes_block}}

{{terms_block}}

Regards,
{{my_name}}
{{company_name}}

{{signature_block}}`,
  },
];

export function builtinFor(recordType: string): Template[] {
  return BUILTIN.filter((t) => t.recordType === recordType);
}
