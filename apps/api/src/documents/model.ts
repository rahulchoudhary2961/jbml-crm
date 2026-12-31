import { rupeeText } from '../email-templates/merge.js';
import { amountInWords } from './words.js';

/** One line as the document prints it. Money is in paise. */
export type DocLine = { description: string; hsn: string | null; quantity: number; unit: string | null; rate: number; gstRate: number; amount: number };
export type DocBank = { label: string; accountName: string | null; bankName: string | null; accountNumber: string | null; ifsc: string | null; branch: string | null; upiId: string | null };
export type DocParty = { name: string | null; address: string | null; gstin: string | null; phone: string | null; email: string | null; website?: string | null; state: string | null };

/** Everything a document prints, read once from the record and the company. Images are bytes and never stored in the snapshot. */
export type DocData = {
  kind: 'deal' | 'quote' | 'invoice';
  title: string;
  number: string | null;
  date: string | null;
  dueDate: string | null;
  seller: DocParty & { pan: string | null; stateName: string | null };
  printCompany: boolean;
  /** The client, with their other legal details (CIN, Udyam number…) as lines of text. */
  billTo: DocParty & { details?: string | null };
  placeOfSupply: string | null;
  lines: DocLine[];
  /** The record's own stored totals, never recomputed. */
  totals: { subtotal: number; cgst: number; sgst: number; igst: number; tax: number; total: number };
  banks: DocBank[];
  /** The UPI payment link the QR code holds, when the template prints one. */
  upiLink: string | null;
  dealTitle: string | null;
  notes: string | null;
  terms: string | null;
  owner: { name: string | null; email: string | null };
  me: { name: string | null; email: string | null };
  signatory: string | null;
};
export type DocImages = { logo?: Buffer; stamp?: Buffer; signature?: Buffer; qr?: Buffer };

/** Blocks a template line may hold on its own. They are kept as "[[name]]" through the merge and drawn by the renderers. */
export const BLOCKS = ['header_block', 'items_table', 'gst_summary', 'bank_block', 'qr_block', 'signature_block'] as const;
export type Block = (typeof BLOCKS)[number];
export const BLOCK_LINE = /^\[\[([a-z_]+)\]\]$/;

export const isInterState = (t: DocData['totals']) => t.igst > 0;

const S = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const num = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3))));

export function lineText(l: DocLine, i: number): string {
  return `${i + 1}. ${l.description} — ${num(l.quantity)}${l.unit ? ` ${l.unit}` : ''} × ${rupeeText(l.rate)}${l.gstRate ? ` + GST ${num(l.gstRate)}%` : ''} = ${rupeeText(l.amount)}`;
}

export function bankText(b: DocBank): string {
  return [
    b.accountName ? `Account name: ${b.accountName}` : '',
    b.bankName ? `Bank: ${b.bankName}` : '',
    b.accountNumber ? `Account no.: ${b.accountNumber}` : '',
    b.ifsc ? `IFSC: ${b.ifsc}` : '',
    b.branch ? `Branch: ${b.branch}` : '',
    b.upiId ? `UPI: ${b.upiId}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** The merge fields of a document. Anything unknown merges to nothing. */
export function documentValues(d: DocData, flags: { stamp: boolean; signature: boolean; qr: boolean }, today: string): Record<string, string> {
  const t = d.totals;
  const first = d.banks[0];
  const v: Record<string, string> = {
    document_title: d.title,
    document_number: S(d.number),
    document_date: S(d.date),
    document_due_date: S(d.dueDate),
    deal_title: S(d.dealTitle),
    today,
    client_name: S(d.billTo.name),
    client_company: S(d.billTo.name),
    client_address: S(d.billTo.address),
    client_gstin: S(d.billTo.gstin),
    client_details: S(d.billTo.details),
    client_email: S(d.billTo.email),
    client_phone: S(d.billTo.phone),
    place_of_supply: S(d.placeOfSupply),
    company_name: d.printCompany ? S(d.seller.name) : '',
    company_gstin: d.printCompany ? S(d.seller.gstin) : '',
    company_pan: d.printCompany ? S(d.seller.pan) : '',
    company_address: d.printCompany ? S(d.seller.address) : '',
    company_phone: d.printCompany ? S(d.seller.phone) : '',
    company_email: d.printCompany ? S(d.seller.email) : '',
    company_website: d.printCompany ? S(d.seller.website) : '',
    company_state: d.printCompany ? S(d.seller.stateName) : '',
    subtotal: rupeeText(t.subtotal),
    cgst: t.cgst ? rupeeText(t.cgst) : '',
    sgst: t.sgst ? rupeeText(t.sgst) : '',
    igst: t.igst ? rupeeText(t.igst) : '',
    tax_total: rupeeText(t.tax),
    total: rupeeText(t.total),
    total_in_words: amountInWords(t.total),
    items: d.lines.map(lineText).join('\n'),
    notes: S(d.notes),
    terms: S(d.terms),
    notes_block: d.notes ? `Notes: ${d.notes}` : '',
    terms_block: d.terms ? `Terms and conditions:\n${d.terms}` : '',
    owner_name: S(d.owner.name),
    owner_email: S(d.owner.email),
    my_name: S(d.me.name),
    my_email: S(d.me.email),
    bank_name: S(first?.bankName),
    bank_account_name: S(first?.accountName),
    bank_account_number: S(first?.accountNumber),
    bank_ifsc: S(first?.ifsc),
    bank_branch: S(first?.branch),
    bank_upi: S(first?.upiId),
    bank_details: d.banks.map(bankText).join('\n\n'),
    // Blocks: kept as markers, drawn by the renderers. A block the template does not print is empty here.
    header_block: d.printCompany ? '[[header_block]]' : '',
    items_table: '[[items_table]]',
    gst_summary: '[[gst_summary]]',
    bank_block: d.banks.length ? '[[bank_block]]' : '',
    qr_block: flags.qr && d.upiLink ? '[[qr_block]]' : '',
    signature_block: flags.stamp || flags.signature ? '[[signature_block]]' : '',
  };
  return v;
}

/** The fields a template may use, for the editor. */
export const FIELD_LIST: { key: string; label: string; group: string }[] = [
  { key: 'client_name', label: 'Client name', group: 'Client' },
  { key: 'client_address', label: 'Client address', group: 'Client' },
  { key: 'client_gstin', label: 'Client GSTIN', group: 'Client' },
  { key: 'client_details', label: 'Client details (CIN, PAN, Udyam number…)', group: 'Client' },
  { key: 'client_email', label: 'Client email', group: 'Client' },
  { key: 'client_phone', label: 'Client phone', group: 'Client' },
  { key: 'place_of_supply', label: 'Place of supply', group: 'Client' },
  { key: 'company_name', label: 'Your company name', group: 'Your company' },
  { key: 'company_gstin', label: 'Your GSTIN', group: 'Your company' },
  { key: 'company_pan', label: 'Your PAN', group: 'Your company' },
  { key: 'company_address', label: 'Your address', group: 'Your company' },
  { key: 'company_phone', label: 'Your phone', group: 'Your company' },
  { key: 'company_email', label: 'Your email', group: 'Your company' },
  { key: 'company_website', label: 'Your website', group: 'Your company' },
  { key: 'document_title', label: 'Document title', group: 'Document' },
  { key: 'document_number', label: 'Number', group: 'Document' },
  { key: 'document_date', label: 'Date', group: 'Document' },
  { key: 'document_due_date', label: 'Due or valid-until date', group: 'Document' },
  { key: 'deal_title', label: 'Deal title', group: 'Document' },
  { key: 'notes', label: 'Notes', group: 'Document' },
  { key: 'terms', label: 'Terms', group: 'Document' },
  { key: 'items', label: 'Lines as text', group: 'Amounts' },
  { key: 'subtotal', label: 'Subtotal', group: 'Amounts' },
  { key: 'cgst', label: 'CGST', group: 'Amounts' },
  { key: 'sgst', label: 'SGST', group: 'Amounts' },
  { key: 'igst', label: 'IGST', group: 'Amounts' },
  { key: 'tax_total', label: 'Total GST', group: 'Amounts' },
  { key: 'total', label: 'Total', group: 'Amounts' },
  { key: 'total_in_words', label: 'Total in words', group: 'Amounts' },
  { key: 'bank_name', label: 'Bank name', group: 'Bank' },
  { key: 'bank_account_name', label: 'Account name', group: 'Bank' },
  { key: 'bank_account_number', label: 'Account number', group: 'Bank' },
  { key: 'bank_ifsc', label: 'IFSC', group: 'Bank' },
  { key: 'bank_upi', label: 'UPI ID', group: 'Bank' },
  { key: 'bank_details', label: 'All chosen bank accounts', group: 'Bank' },
  { key: 'owner_name', label: "Owner's name", group: 'People' },
  { key: 'my_name', label: 'My name', group: 'People' },
  { key: 'today', label: "Today's date", group: 'People' },
  { key: 'header_block', label: 'Block: company header with logo', group: 'Blocks' },
  { key: 'items_table', label: 'Block: table of lines', group: 'Blocks' },
  { key: 'gst_summary', label: 'Block: GST split and total', group: 'Blocks' },
  { key: 'bank_block', label: 'Block: bank accounts', group: 'Blocks' },
  { key: 'qr_block', label: 'Block: UPI QR code', group: 'Blocks' },
  { key: 'signature_block', label: 'Block: stamp and signature', group: 'Blocks' },
  { key: 'notes_block', label: 'Block: notes with label', group: 'Blocks' },
  { key: 'terms_block', label: 'Block: terms with label', group: 'Blocks' },
];
