// Quotes and invoices client types and helpers (CRM-09, CRM-11).
import { rupees } from './deals';

export interface LineItem {
  id: string;
  product_id: string | null;
  description: string;
  quantity: string | number;
  unit_price_in_paise: number;
  gst_rate: string | number;
  line_total_in_paise: number;
  hsn_sac_code: string | null;
  unit: string | null;
}
export interface Payment {
  id: string;
  amount_in_paise: number;
  payment_method: string | null;
  transaction_id: string | null;
  notes: string | null;
  paid_at: string;
}
export interface InvoiceSummary {
  id: string;
  /** Whether this person may change it from the list (CRM-34): their role allows it, and it is not cancelled or paid into. */
  can_edit?: boolean;
  invoice_number: string;
  invoice_date: string;
  due_date: string | null;
  invoice_type: 'quote' | 'invoice';
  status: string;
  subtotal_in_paise: number;
  total_tax_in_paise: number;
  total_in_paise: number;
  payment_status: string;
  paid_amount_in_paise: number;
  bill_to_name: string | null;
  /** Which of our own companies issued it; null is the main one (CRM-11). */
  own_company_id?: string | null;
  contact_id: string | null;
  deal_id: string | null;
  last_paid_at: string | null;
  /** Since when it needs someone (CRM-32). */
  focus_at?: string | null;
  owner_id?: string | null;
  created_at: string;
  /** The stage it sits in (CRM-39); the status follows it. */
  stage_id?: string | null;
  stage_name?: string | null;
  stage_color?: string | null;
  stage_semantic?: 'open' | 'won' | 'lost' | null;
  /** Custom field values by field code (ADM-13). */
  custom?: Record<string, unknown>;
}

/** A stage of quotes or invoices (CRM-39). */
export interface DocumentStage {
  id: string;
  code: string;
  name: string;
  position: number;
  semantic: 'open' | 'won' | 'lost';
  status: string;
  color: string | null;
  is_system: boolean;
  document_count?: number;
}

/** The kind of stage a document is in, as the tone of its chip when the company has not chosen a colour. */
export const SEMANTIC_TONE: Record<'open' | 'won' | 'lost', 'info' | 'success' | 'danger'> = { open: 'info', won: 'success', lost: 'danger' };
export interface Invoice extends InvoiceSummary {
  /** The number it had in the file it was imported from (CRM-34). */
  import_number?: string | null;
  place_of_supply: string | null;
  place_of_supply_name: string | null;
  cgst_amount_in_paise: number;
  sgst_amount_in_paise: number;
  igst_amount_in_paise: number;
  notes: string | null;
  terms_conditions: string | null;
  bill_to_address: string | null;
  bill_to_gstin: string | null;
  /** Which of the customer's sets of details was billed; null is the main ones (CRM-08). */
  bill_to_set: string | null;
  bill_to_phone: string | null;
  bill_to_email: string | null;
  source_quote_id: string | null;
  /** A quote that already has an invoice that still stands. */
  has_invoice: boolean;
  deal_name: string | null;
  line_items: LineItem[];
  payments: Payment[];
  seller: {
    name: string;
    gstin: string | null;
    state: string | null;
    state_name: string | null;
    address: string | null;
    phone: string | null;
    email: string | null;
    pan: string | null;
    bank_details: string | null;
    upi_id: string | null;
  };
}

export const STATUS_LABEL: Record<string, string> = {
  draft: 'Draft',
  sent: 'Sent',
  viewed: 'Viewed',
  accepted: 'Accepted',
  rejected: 'Rejected',
  paid: 'Paid',
  overdue: 'Overdue',
  cancelled: 'Cancelled',
};
export const STATUS_TONE: Record<string, 'neutral' | 'info' | 'success' | 'danger' | 'warning' | 'ai'> = {
  draft: 'neutral',
  sent: 'info',
  viewed: 'info',
  accepted: 'success',
  rejected: 'danger',
  paid: 'success',
  overdue: 'danger',
  cancelled: 'neutral',
};
export const GST_SLABS = [0, 5, 12, 18, 28, 40, 3, 0.25];
export const PAYMENT_METHODS: Record<string, string> = {
  upi: 'UPI',
  bank_transfer: 'Bank transfer (NEFT/RTGS/IMPS)',
  cash: 'Cash',
  cheque: 'Cheque',
  card: 'Card',
  net_banking: 'Net banking',
  other: 'Other',
};

/** UPI payment link for the amount still due (opens GPay, PhonePe, Paytm…). */
export function upiLink(inv: Pick<Invoice, 'seller' | 'total_in_paise' | 'paid_amount_in_paise' | 'invoice_number'>): string | null {
  if (!inv.seller?.upi_id) return null;
  const due = (inv.total_in_paise - inv.paid_amount_in_paise) / 100;
  if (due <= 0) return null;
  const p = new URLSearchParams({ pa: inv.seller.upi_id, pn: inv.seller.name, am: due.toFixed(2), cu: 'INR', tn: `Invoice ${inv.invoice_number}` });
  return `upi://pay?${p.toString()}`;
}

/** The message sent on WhatsApp or by email with the document. */
export function shareText(inv: Invoice, printUrl: string): string {
  const kind = inv.invoice_type === 'quote' ? 'Quote' : 'Invoice';
  const due = inv.total_in_paise - inv.paid_amount_in_paise;
  const lines = [
    `${kind} ${inv.invoice_number} from ${inv.seller.name}`,
    `Amount: ${rupees(inv.total_in_paise)}${inv.invoice_type === 'invoice' && inv.paid_amount_in_paise ? ` (due ${rupees(due)})` : ''}`,
    inv.due_date && inv.invoice_type === 'invoice' ? `Due by: ${inv.due_date}` : '',
    `View: ${printUrl}`,
    inv.invoice_type === 'invoice' && inv.seller.upi_id && due > 0 ? `Pay by UPI to ${inv.seller.upi_id}` : '',
  ];
  return lines.filter(Boolean).join('\n');
}

/** Amount in words, Indian system: 252000.50 -> "Two Lakh Fifty-Two Thousand Rupees and Fifty Paise Only". */
export function amountInWords(paise: number): string {
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = (n: number) => (n < 20 ? ones[n] : `${tens[Math.floor(n / 10)]}${n % 10 ? `-${ones[n % 10]}` : ''}`);
  const three = (n: number) => [n >= 100 ? `${ones[Math.floor(n / 100)]} Hundred` : '', two(n % 100)].filter(Boolean).join(' ');
  const words = (n: number): string => {
    if (n === 0) return 'Zero';
    const parts: string[] = [];
    const crore = Math.floor(n / 1e7);
    const lakh = Math.floor((n % 1e7) / 1e5);
    const thousand = Math.floor((n % 1e5) / 1e3);
    const rest = n % 1e3;
    if (crore) parts.push(`${words(crore)} Crore`);
    if (lakh) parts.push(`${two(lakh)} Lakh`);
    if (thousand) parts.push(`${two(thousand)} Thousand`);
    if (rest) parts.push(three(rest));
    return parts.join(' ');
  };
  const r = Math.floor(paise / 100);
  const p = paise % 100;
  return `${words(r)} Rupees${p ? ` and ${two(p)} Paise` : ''} Only`;
}
