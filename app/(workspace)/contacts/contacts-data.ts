// Sample contacts data. Replace with the real API when the backend exists.

export type ContactType = 'Client' | 'Supplier' | 'Dealer' | 'Partner';
export type ContactTone = 'info' | 'success' | 'warning' | 'danger' | 'neutral';

export interface Person {
  id: string;
  name: string;
  role: string; // e.g. "Head of purchase", "Owner", "Sales manager"
  company: string;
  type: ContactType;
  phone: string; // e.g. "+91 98290 ••• 12"
  owner: string;
  openDeals: { count: number; value: number }; // { 1, 1240000 } -> "1 · ₹12.4 L"
  lastActivity: string; // e.g. "Call · today", "Email · 9 days ago"
}

export interface Company {
  id: string;
  /** Short name, as written on contacts. */
  name: string;
  /** Registered name, shown in the detail panel. */
  legalName?: string;
  type: ContactType;
  location: string; // e.g. "Jaipur, Rajasthan"
  clientSince: string; // e.g. "2023"
  employees: string; // e.g. "100-250"
  gstin: string; // e.g. "18AABCT3645H1Z5"
  address: string;
  owner: string;
  website?: string;
}

export const contactTypes: { type: ContactType; color: string }[] = [
  { type: 'Client', color: 'bg-success-subtle text-success-strong' },
  { type: 'Supplier', color: 'bg-info-subtle text-info-strong' },
  { type: 'Dealer', color: 'bg-warning-subtle text-warning-strong' },
  { type: 'Partner', color: 'bg-danger-subtle text-danger-strong' },
];

const people: Person[] = [
  {
    id: 'p1',
    name: 'Meera Joshi',
    role: 'Head of purchase',
    company: 'Jaipur Handlooms',
    type: 'Client',
    phone: '+91 98290 ••• 12',
    owner: 'Arjun Mehta',
    openDeals: { count: 1, value: 1240000 },
    lastActivity: 'Call · today',
  },
  {
    id: 'p2',
    name: 'Suresh Patel',
    role: 'Owner',
    company: 'Patel Garments',
    type: 'Client',
    phone: '+91 98250 ••• 21',
    owner: 'Arjun Mehta',
    openDeals: { count: 1, value: 680000 },
    lastActivity: 'WhatsApp · today',
  },
  {
    id: 'p3',
    name: 'Ramesh Khatri',
    role: 'Sales manager',
    company: 'Surat Spinning Mills',
    type: 'Supplier',
    phone: '+91 98790 ••• 44',
    owner: 'Rohit Verma',
    openDeals: { count: 0, value: 0 },
    lastActivity: 'Visit · Mon',
  },
  {
    id: 'p4',
    name: 'John Mathew',
    role: 'Procurement',
    company: 'Kochi Home Linen',
    type: 'Client',
    phone: '+91 98470 ••• 58',
    owner: 'Priya Sharma',
    openDeals: { count: 1, value: 1510000 },
    lastActivity: 'Email · 9 days ago',
  },
  {
    id: 'p5',
    name: 'Imran Qureshi',
    role: 'Director',
    company: 'Lucknow Chikan Co.',
    type: 'Client',
    phone: '+91 98390 ••• 76',
    owner: 'Neha Kapoor',
    openDeals: { count: 1, value: 920000 },
    lastActivity: 'Demo · Fri',
  },
  {
    id: 'p6',
    name: 'Amit Bhatia',
    role: 'Owner',
    company: 'Bhatia Textiles, Ludhiana',
    type: 'Dealer',
    phone: '+91 98150 ••• 03',
    owner: 'Kavya Nair',
    openDeals: { count: 0, value: 0 },
    lastActivity: 'Order · last week',
  },
  {
    id: 'p7',
    name: 'Lakshmi Srinivasan',
    role: 'Partner',
    company: 'Chennai Logistics',
    type: 'Partner',
    phone: '+91 98410 ••• 67',
    owner: 'Rohit Verma',
    openDeals: { count: 0, value: 0 },
    lastActivity: 'Call · 2 weeks ago',
  },
  {
    id: 'p8',
    name: 'Rakesh Gupta',
    role: 'Admin head',
    company: 'Gupta Uniforms',
    type: 'Client',
    phone: '+91 98110 ••• 64',
    owner: 'Arjun Mehta',
    openDeals: { count: 1, value: 790000 },
    lastActivity: 'Follow-up · overdue',
  },
  {
    id: 'p9',
    name: 'Nisha Shah',
    role: 'Accounts',
    company: 'Ahmedabad Prints',
    type: 'Client',
    phone: '+91 98240 ••• 85',
    owner: 'Neha Kapoor',
    openDeals: { count: 0, value: 0 },
    lastActivity: 'Invoice paid · Mon',
  },
  {
    id: 'p10',
    name: 'Deepak Kumar',
    role: 'Dispatch',
    company: 'Surat Spinning Mills',
    type: 'Supplier',
    phone: '+91 98790 ••• 19',
    owner: 'Rohit Verma',
    openDeals: { count: 0, value: 0 },
    lastActivity: 'Delivery · Tue',
  },
];

export const contacts = {
  people,
  companies: [
    {
      id: 'c1',
      name: 'Jaipur Handlooms',
      legalName: 'Jaipur Handlooms Pvt Ltd',
      type: 'Client',
      location: 'Jaipur, Rajasthan',
      clientSince: '2023',
      employees: '100-250',
      gstin: '08AABCT3645H1Z5',
      address: 'Sitapura Industrial Area, Jaipur',
      owner: 'Arjun Mehta',
      website: 'jaipurhandlooms.com',
    },
  ] as Company[],
};
