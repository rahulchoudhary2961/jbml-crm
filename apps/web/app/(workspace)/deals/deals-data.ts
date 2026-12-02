// Sample data copied from the Deals screen. Replace with the real API when the backend exists.

export type StageId = 'new' | 'qualified' | 'proposal' | 'negotiation' | 'won';
export type TagTone = 'info' | 'success' | 'ai';
export type OwnerTone = 'neutral' | 'success' | 'amber' | 'ai' | 'info';

export interface Deal {
  id: string;
  title: string;
  company: string;
  /** Rupees. */
  value: number;
  stage: StageId;
  /** Highlighted note on the card, e.g. "Quote opened 2 times". */
  tag?: { text: string; tone: TagTone };
  owner: { initials: string; name: string; tone: OwnerTone };
  /** Next step shown at the bottom right. */
  next: string;
  /** Next step is overdue or missing, shown in red. */
  urgent?: boolean;
}

export interface Stage {
  id: StageId;
  name: string;
  /** Top border colour (a token class). */
  accent: string;
  /** Deals in this stage that are not in the sample list below, and their total value in rupees. */
  hiddenCount: number;
  hiddenValue: number;
}

export const PIPELINE = 'Wholesale';

export const stages: Stage[] = [
  { id: 'new', name: 'New', accent: 'border-t-chart-blue-light', hiddenCount: 5, hiddenValue: 1_060_000 },
  { id: 'qualified', name: 'Qualified', accent: 'border-t-chart-1', hiddenCount: 3, hiddenValue: 1_150_000 },
  { id: 'proposal', name: 'Proposal sent', accent: 'border-t-primary', hiddenCount: 2, hiddenValue: 940_000 },
  { id: 'negotiation', name: 'Negotiation', accent: 'border-t-info-strong', hiddenCount: 2, hiddenValue: 0 },
  { id: 'won', name: 'Won', accent: 'border-t-success', hiddenCount: 9, hiddenValue: 3_100_000 },
];

const RV = { initials: 'RV', name: 'Rohit Verma', tone: 'success' } as const;
const AM = { initials: 'AM', name: 'Arjun Mehta', tone: 'amber' } as const;
const NK = { initials: 'NK', name: 'Neha Kapoor', tone: 'ai' } as const;
const PS = { initials: 'PS', name: 'Priya Sharma', tone: 'info' } as const;
const NONE = { initials: '?', name: 'No owner', tone: 'neutral' } as const;

export const deals: Deal[] = [
  { id: 'd1', title: 'Festive stock', company: 'Surat Silk House', value: 350000, stage: 'new', owner: RV, next: 'Call · today 3 PM', urgent: true },
  { id: 'd2', title: 'Hotel linen', company: 'Noor Fabrics', value: 340000, stage: 'new', owner: RV, next: 'Meeting · Mon' },
  { id: 'd3', title: 'Wedding season order', company: 'Bansal Sarees', value: 90000, stage: 'new', owner: NONE, next: 'No activity planned', urgent: true },

  { id: 'd4', title: 'Bulk order — 2,000 m', company: 'Patel Garments', value: 680000, stage: 'qualified', owner: AM, next: 'Send quote · today', urgent: true },
  { id: 'd5', title: 'Spring collection', company: 'Desai Boutique', value: 120000, stage: 'qualified', owner: NK, next: 'Email · Tue' },
  { id: 'd6', title: 'Uniform fabric', company: 'Punjab School Supplies', value: 260000, stage: 'qualified', owner: { ...NK, initials: 'KN', name: 'Kavya Nair', tone: 'amber' }, next: 'Call · Wed' },

  { id: 'd7', title: 'Embroidered cotton', company: 'Lucknow Chikan Co.', value: 920000, stage: 'proposal', tag: { text: 'Quote opened 2 times', tone: 'info' }, owner: NK, next: 'Demo · Fri' },
  { id: 'd8', title: 'Annual contract', company: 'Delhi Uniforms', value: 790000, stage: 'proposal', owner: AM, next: 'Follow-up · overdue', urgent: true },
  { id: 'd9', title: 'Store opening', company: 'Chennai Silks Retail', value: 450000, stage: 'proposal', owner: RV, next: 'Email · Thu' },

  { id: 'd10', title: 'Annual cotton supply', company: 'Jaipur Handlooms', value: 1240000, stage: 'negotiation', tag: { text: 'Quote viewed 3 times', tone: 'info' }, owner: AM, next: 'Call · today 4 PM', urgent: true },
  { id: 'd11', title: 'Hotel chain linen', company: 'Kochi Home Linen', value: 1510000, stage: 'negotiation', tag: { text: 'AI: at risk — no reply in 9 days', tone: 'ai' }, owner: PS, next: 'Email · Mon' },

  { id: 'd12', title: 'Outlet restock', company: 'Mumbai Mills Outlet', value: 840000, stage: 'won', tag: { text: 'Invoice paid', tone: 'success' }, owner: PS, next: 'Paid' },
  { id: 'd13', title: 'Printed cotton', company: 'Ahmedabad Prints', value: 560000, stage: 'won', owner: AM, next: 'Invoice sent' },
  { id: 'd14', title: 'Festive kurtas fabric', company: 'Indore Fashion Hub', value: 320000, stage: 'won', owner: NK, next: 'Paid' },
];
