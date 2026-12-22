/** Channels (phase 9): types and labels shared by the inbox, the settings and the call log. */

export type ChannelKind = 'email' | 'whatsapp' | 'sms' | 'telephony' | 'website_chat' | 'instagram' | 'facebook';
export type MessageChannel = Exclude<ChannelKind, 'telephony'>;

export const CHANNEL_LABEL: Record<ChannelKind, string> = {
  email: 'Email',
  whatsapp: 'WhatsApp',
  sms: 'SMS',
  telephony: 'Phone calls',
  website_chat: 'Website chat',
  instagram: 'Instagram',
  facebook: 'Facebook Messenger',
};
export const MESSAGE_CHANNELS: MessageChannel[] = ['whatsapp', 'email', 'sms', 'website_chat', 'instagram', 'facebook'];

export interface ChannelSetting {
  kind: ChannelKind;
  label: string;
  enabled: boolean;
  provider: string | null;
  providers: { id: string; label: string }[];
  sent_by_test: number;
}

export interface ConversationRow {
  id: string;
  channel: MessageChannel;
  customer_name: string | null;
  customer_phone: string | null;
  customer_email: string | null;
  subject: string | null;
  status: 'open' | 'closed';
  blocked: boolean;
  unread: number;
  assigned_to: string | null;
  last_message_at: string;
  last_preview: string | null;
  last_direction: 'in' | 'out' | null;
  waiting_since: string | null;
  lead_id: string | null;
  deal_id: string | null;
  response_seconds: number | null;
  record_name: string | null;
}
export interface InboxPage {
  conversations: ConversationRow[];
  total: number;
  counts: { open: number; mine: number; unassigned: number; unread: number; all_count: number };
}
export interface Message {
  id: string;
  direction: 'in' | 'out';
  body: string;
  author_id: string | null;
  status: string;
  created_at: string;
}
export interface ConversationView {
  conversation: ConversationRow & { accepted_at: string | null; accepted_by: string | null; first_response_at: string | null; created_at: string; external_id: string };
  messages: Message[];
  record: { type: 'lead' | 'deal'; id: string; name: string | null } | null;
  can_reply: boolean;
  channel_ready: boolean;
}

export interface Call {
  id: string;
  direction: 'inbound' | 'outbound';
  status: 'answered' | 'missed' | 'dialled' | 'no_answer';
  from_number: string;
  to_number: string;
  user_id: string | null;
  duration_seconds: number;
  recording_url: string | null;
  lead_id: string | null;
  deal_id: string | null;
  blocked: boolean;
  started_at: string;
}

export const customerName = (c: Pick<ConversationRow, 'customer_name' | 'customer_email' | 'customer_phone' | 'channel'>) =>
  c.customer_name ?? c.customer_email ?? c.customer_phone ?? `${CHANNEL_LABEL[c.channel]} visitor`;

/** "4 min", "2 h 5 min", "3 days": how long something has waited. */
export function waited(fromIso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(fromIso).getTime()) / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h${m % 60 ? ` ${m % 60} min` : ''}`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? '' : 's'}`;
}
export const seconds = (s: number | null) => (s === null ? '—' : s < 60 ? `${s} s` : waited(new Date(Date.now() - s * 1000).toISOString()));
export const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
