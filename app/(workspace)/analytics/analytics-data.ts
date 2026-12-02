// Sample analytics data. Replace with real API when backend exists.

export interface AnalyticsStats {
  revenueThisQuarter: { value: number; change: number; changeType: 'up' | 'down' };
  winRate: { value: number; change: number; changeType: 'up' | 'down' };
  averageDeal: { value: number; change: number; changeType: 'neutral' };
  salesCycle: { value: number; change: number; changeType: 'down' };
  newLeads: { value: number; month: string };
}

export interface RevenueMonth {
  month: string;
  value: number;
  isCurrent?: boolean;
}

export interface FunnelStage {
  name: string;
  count: number;
  rate: number; // percentage
}

export interface LeadSource {
  source: string;
  count: number;
}

export interface TeamMember {
  name: string;
  won: number;
  revenue: number;
  calls: number;
  winRate: number;
}

export interface MarketingChannel {
  channel: string;
  spend: number;
  leads: number;
  costPerLead: number;
  dealsWon: number;
  revenue: number;
  returnMultiplier: number;
}

export const stats: AnalyticsStats = {
  revenueThisQuarter: { value: 18600000, change: 12, changeType: 'up' },
  winRate: { value: 34, change: 3, changeType: 'up' },
  averageDeal: { value: 480000, change: 0, changeType: 'neutral' },
  salesCycle: { value: 23, change: 4, changeType: 'down' },
  newLeads: { value: 412, month: 'November' },
};

export const revenueByMonth: RevenueMonth[] = [
  { month: 'Jul', value: 4200000 },
  { month: 'Aug', value: 5100000 },
  { month: 'Sep', value: 4800000 },
  { month: 'Oct', value: 8200000 },
  { month: 'Nov', value: 8200000 },
  { month: 'Dec', value: 2600000, isCurrent: true },
];

export const salesFunnel: FunnelStage[] = [
  { name: 'Leads', count: 412, rate: 100 },
  { name: 'Qualified', count: 186, rate: 45 },
  { name: 'Proposal sent', count: 94, rate: 51 },
  { name: 'Negotiation', count: 52, rate: 55 },
  { name: 'Won', count: 31, rate: 60 },
];

export const revenueBySource: LeadSource[] = [
  { source: 'Website forms', count: 62 },
  { source: 'WhatsApp', count: 48 },
  { source: 'Referral', count: 31 },
  { source: 'Trade fair', count: 24 },
  { source: 'Instagram', count: 14 },
  { source: 'Phone calls', count: 7 },
];

export const teamPerformance: TeamMember[] = [
  { name: 'Arjun Mehta', won: 11, revenue: 5840000, calls: 214, winRate: 41 },
  { name: 'Neha Kapoor', won: 8, revenue: 3910000, calls: 167, winRate: 36 },
  { name: 'Priya Sharma', won: 5, revenue: 4470000, calls: 92, winRate: 38 },
  { name: 'Rohit Verma', won: 4, revenue: 2630000, calls: 188, winRate: 27 },
  { name: 'Kavya Nair', won: 3, revenue: 1750000, calls: 143, winRate: 24 },
];

export const marketingChannels: MarketingChannel[] = [
  { channel: 'Instagram ads', spend: 120000, leads: 58, costPerLead: 2069, dealsWon: 6, revenue: 1400000, returnMultiplier: 11.7 },
  { channel: 'Google search ads', spend: 240000, leads: 96, costPerLead: 2500, dealsWon: 9, revenue: 3100000, returnMultiplier: 13.1 },
  { channel: 'WhatsApp campaigns', spend: 18000, leads: 46, costPerLead: 391, dealsWon: 7, revenue: 1820000, returnMultiplier: 101 },
  { channel: 'Trade fair stall', spend: 350000, leads: 44, costPerLead: 7955, dealsWon: 5, revenue: 2400000, returnMultiplier: 6.9 },
];
