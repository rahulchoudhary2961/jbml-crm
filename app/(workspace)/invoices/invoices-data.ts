// Sample invoices and quotes data. Replace with the real API when the backend exists.

export type InvoiceStatus = 'Draft' | 'Sent' | 'Paid' | 'Overdue' | 'Partly paid';

export interface LineItem {
  description: string;
  quantity: number;
  unit: string; // e.g. "m", "kg"
  rate: number;
  amount: number; // quantity × rate
}

export interface Invoice {
  id: string;
  number: string; // e.g. "INV-2026-0418"
  issuedDate: string; // e.g. "3 Dec 2026"
  dueDate: string; // e.g. "18 Dec 2026"
  client: string;
  amount: number; // in rupees
  status: InvoiceStatus;
  statusDetail?: string; // e.g. "Not sent yet", "Viewed yesterday", "UPI · 2 Dec", "₹70,000 by net banking"
  lineItems?: LineItem[];
  discount?: number;
  taxRate?: number;
  taxableValue?: number;
  companyName?: string;
  companyAddress?: string;
  companyGSTIN?: string;
  billedTo?: string;
  billedToAddress?: string;
  billedToGSTIN?: string;
}

export interface InvoiceStats {
  outstanding: { count: number; value: number };
  overdue: { count: number; oldestDays: number; value: number };
  paidThisMonth: { count: number; value: number };
  avgTimeToPay: number;
  avgTimeToPayChange: number; // e.g. -5 means down from 23 days
}

export const invoiceStats: InvoiceStats = {
  outstanding: { count: 14, value: 860000 },
  overdue: { count: 2, oldestDays: 8, value: 250000 },
  paidThisMonth: { count: 22, value: 1420000 },
  avgTimeToPay: 18,
  avgTimeToPayChange: -5,
};

export const invoices: Invoice[] = [
  {
    id: 'inv1',
    number: 'INV-2026-0418',
    issuedDate: '3 Dec',
    dueDate: '18 Dec',
    client: 'Jaipur Handlooms',
    amount: 1236900,
    status: 'Draft',
    statusDetail: 'Not sent yet',
    lineItems: [
      {
        description: 'Cotton fabric, 60s',
        quantity: 8000,
        unit: 'm',
        rate: 140,
        amount: 1120000,
      },
      {
        description: 'Reactive dyeing',
        quantity: 8000,
        unit: 'm',
        rate: 15,
        amount: 120000,
      },
      { description: 'Freight to Jaipur', quantity: 1, unit: '', rate: 0, amount: 0 },
    ],
    discount: 62000,
    taxableValue: 1178000,
    taxRate: 5,
    companyName: 'Sharma Textiles',
    companyAddress: 'Ring Road, Surat, Gujarat',
    companyGSTIN: '[GSTIN]',
    billedTo: 'Jaipur Handlooms Pvt Ltd',
    billedToAddress: 'Sitapura, Jaipur, Rajasthan',
    billedToGSTIN: '[GSTIN]',
  },
  {
    id: 'inv2',
    number: 'INV-2026-0417',
    issuedDate: '28 Nov',
    dueDate: '13 Dec',
    client: 'Mumbai Mills Outlet',
    amount: 820000,
    status: 'Paid',
    statusDetail: 'UPI · 2 Dec',
  },
  {
    id: 'inv3',
    number: 'INV-2026-0416',
    issuedDate: '27 Nov',
    dueDate: '12 Dec',
    client: 'Ahmedabad Prints',
    amount: 588000,
    status: 'Sent',
    statusDetail: 'Viewed yesterday',
  },
  {
    id: 'inv4',
    number: 'INV-2026-0415',
    issuedDate: '25 Nov',
    dueDate: '10 Dec',
    client: 'Indore Fashion Hub',
    amount: 336000,
    status: 'Paid',
    statusDetail: 'Card · 30 Nov',
  },
  {
    id: 'inv5',
    number: 'INV-2026-0412',
    issuedDate: '10 Nov',
    dueDate: '25 Nov',
    client: 'Jaipur Handlooms',
    amount: 210000,
    status: 'Overdue',
    statusDetail: 'Reminder sent 2 Dec',
  },
  {
    id: 'inv6',
    number: 'INV-2026-0410',
    issuedDate: '8 Nov',
    dueDate: '23 Nov',
    client: 'Delhi Uniforms',
    amount: 145000,
    status: 'Partly paid',
    statusDetail: '₹70,000 by net banking',
  },
  {
    id: 'inv7',
    number: 'INV-2026-0407',
    issuedDate: '4 Nov',
    dueDate: '19 Nov',
    client: 'Bhatia Textiles',
    amount: 96000,
    status: 'Paid',
    statusDetail: 'UPI · 18 Nov',
  },
  {
    id: 'inv8',
    number: 'INV-2026-0405',
    issuedDate: '2 Nov',
    dueDate: '17 Nov',
    client: 'Lucknow Chikan Co.',
    amount: 42000,
    status: 'Overdue',
    statusDetail: 'Reminder sent 29 Nov',
  },
];
