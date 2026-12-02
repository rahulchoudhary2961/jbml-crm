// Sample data copied from the Leads screen. Replace with the real API when the backend exists.

export type LeadStatus = 'New' | 'Contacted' | 'In progress' | 'Qualified' | 'Not interested';
export type LeadSource = 'Website form' | 'WhatsApp' | 'Instagram' | 'Trade fair' | 'Referral' | 'Phone call';

export interface Lead {
  id: string;
  name: string;
  company: string;
  /** Shown after the company only when it is short, as in the design. */
  city?: string;
  source: LeadSource;
  status: LeadStatus;
  /** null = unassigned */
  owner: string | null;
  phone: string;
  /** Estimated deal value in rupees, null when unknown. */
  value: number | null;
  created: string;
  nextStep: string | null;
  /** Shown in red when the next step is time-critical. */
  urgent?: boolean;
}

export const CURRENT_USER = 'Priya Sharma';

export const statuses: LeadStatus[] = ['New', 'Contacted', 'In progress', 'Qualified', 'Not interested'];
export const sources: LeadSource[] = ['Website form', 'WhatsApp', 'Instagram', 'Trade fair', 'Referral', 'Phone call'];

export const leads: Lead[] = [
  { id: 'l1', name: 'Suresh Patel', company: 'Patel Garments', city: 'Surat', source: 'WhatsApp', status: 'New', owner: null, phone: '+91 98250 ••• 21', value: 680000, created: 'Today', nextStep: 'Call within 2 hours', urgent: true },
  { id: 'l2', name: 'Anita Desai', company: 'Desai Boutique', city: 'Pune', source: 'Instagram', status: 'Contacted', owner: 'Neha Kapoor', phone: '+91 98220 ••• 07', value: 120000, created: 'Today', nextStep: 'Send catalogue' },
  { id: 'l3', name: 'Rakesh Gupta', company: 'Gupta Uniforms', city: 'Delhi', source: 'Website form', status: 'In progress', owner: 'Arjun Mehta', phone: '+91 98110 ••• 64', value: 790000, created: 'Yesterday', nextStep: 'Follow-up call, 4 PM' },
  { id: 'l4', name: 'Fatima Sheikh', company: 'Noor Fabrics', source: 'Trade fair', status: 'New', owner: 'Rohit Verma', phone: '+91 98490 ••• 33', value: 340000, created: 'Yesterday', nextStep: 'Book a meeting' },
  { id: 'l5', name: 'John Mathew', company: 'Kochi Home Linen', source: 'Referral', status: 'Qualified', owner: 'Priya Sharma', phone: '+91 98470 ••• 58', value: 1510000, created: '1 Dec', nextStep: 'Convert to deal' },
  { id: 'l6', name: 'Harpreet Kaur', company: 'Punjab School Supplies', source: 'Phone call', status: 'Contacted', owner: 'Kavya Nair', phone: '+91 98140 ••• 90', value: 260000, created: '30 Nov', nextStep: 'Send quote' },
  { id: 'l7', name: 'Vijay Reddy', company: 'Reddy Exports', source: 'Website form', status: 'Not interested', owner: 'Arjun Mehta', phone: '+91 98480 ••• 12', value: null, created: '29 Nov', nextStep: null },
  { id: 'l8', name: 'Pooja Bansal', company: 'Bansal Sarees', city: 'Jaipur', source: 'WhatsApp', status: 'New', owner: null, phone: '+91 98290 ••• 45', value: 90000, created: '29 Nov', nextStep: 'Call within 2 hours', urgent: true },
  { id: 'l9', name: 'Imran Qureshi', company: 'Lucknow Chikan Co.', source: 'Instagram', status: 'In progress', owner: 'Neha Kapoor', phone: '+91 98390 ••• 76', value: 920000, created: '28 Nov', nextStep: 'Demo on Friday' },
  { id: 'l10', name: 'Sneha Iyer', company: 'Chennai Silks Retail', source: 'Referral', status: 'Contacted', owner: 'Rohit Verma', phone: '+91 98400 ••• 29', value: 450000, created: '27 Nov', nextStep: 'Follow-up email' },
];

/** Sample "where leads came from" split for November (share of 412 leads). */
export const sourceMix: { source: LeadSource; percent: number; color: string }[] = [
  { source: 'Website form', percent: 38, color: 'bg-chart-1' },
  { source: 'WhatsApp', percent: 22, color: 'bg-chart-2' },
  { source: 'Instagram', percent: 14, color: 'bg-chart-3' },
  { source: 'Trade fair', percent: 11, color: 'bg-chart-4' },
  { source: 'Referral', percent: 9, color: 'bg-chart-5' },
  { source: 'Phone call', percent: 6, color: 'bg-chart-6' },
];
