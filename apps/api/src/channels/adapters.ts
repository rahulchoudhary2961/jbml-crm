import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

/** The channels a company can talk to customers on (phase 9). */
export const CHANNEL_KINDS = ['email', 'whatsapp', 'sms', 'telephony', 'website_chat', 'instagram', 'facebook'] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];
/** Channels that carry messages (telephony carries calls). */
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

/**
 * As in Bitrix24 (CRM-35): the exceptions list stops email, calls and SMS from a listed address opening a NEW lead or deal. Chats
 * (website chat, WhatsApp, Instagram, Facebook: Bitrix24's "open channels") are not blocked, and a message on a thread that already
 * exists is always logged.
 */
export const BLOCKABLE: ReadonlySet<ChannelKind> = new Set(['email', 'sms', 'telephony']);

/** What a provider hands us for a message that arrived. */
export interface IncomingMessage {
  /** The thread: a phone number, an email thread id or sender, a social account id, a website visitor id. */
  threadKey: string;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  subject?: string | null;
  text: string;
  /** The provider's id for the message, so a retry is not stored twice. */
  externalId?: string | null;
}
export interface OutgoingMessage {
  conversationId: string;
  /** The customer's address on the channel. */
  to: string;
  subject?: string | null;
  text: string;
}
export interface SendResult {
  externalId: string;
}

/**
 * One interface per kind of channel. A real provider (a WhatsApp BSP, an email service, an SMS gateway, Meta's APIs) implements it
 * when it is chosen; until then the test adapter stands in. Incoming messages reach InboxService.receive() from the provider's webhook
 * (or, in development, from the "simulate incoming" button).
 */
export interface MessageAdapter {
  readonly kind: MessageChannel;
  readonly provider: string;
  send(tenantId: string, msg: OutgoingMessage): Promise<SendResult>;
}
export type EmailAdapter = MessageAdapter & { readonly kind: 'email' };
export type WhatsAppAdapter = MessageAdapter & { readonly kind: 'whatsapp' };
export type SmsAdapter = MessageAdapter & { readonly kind: 'sms' };
export type InstagramAdapter = MessageAdapter & { readonly kind: 'instagram' };
export type FacebookAdapter = MessageAdapter & { readonly kind: 'facebook' };
export type WebsiteChatAdapter = MessageAdapter & { readonly kind: 'website_chat' };

/** What a telephony provider hands us about a call that happened. */
export interface CallEvent {
  direction: 'inbound' | 'outbound';
  status: 'answered' | 'missed' | 'no_answer' | 'dialled';
  from: string;
  to: string;
  durationSeconds?: number;
  recordingUrl?: string | null;
  externalId?: string | null;
  startedAt?: Date;
}
export interface TelephonyAdapter {
  readonly kind: 'telephony';
  readonly provider: string;
  /** Click to call: rings the person's phone, then the customer's. */
  placeCall(tenantId: string, call: { userId: string; to: string }): Promise<SendResult>;
}

/** Writes what would have been sent to channel_outbox. Never touches the network. */
async function record(db: DatabaseService, tenantId: string, channel: ChannelKind, to: string, body: string | null, payload: Record<string, unknown>): Promise<SendResult> {
  const externalId = `test-${randomUUID()}`;
  await db.query(
    `INSERT INTO channel_outbox (tenant_id, channel, provider, to_address, body, payload, external_id) VALUES ($1, $2, 'test', $3, $4, $5, $6)`,
    [tenantId, channel, to, body, JSON.stringify(payload), externalId],
    { tenantId, system: true }
  );
  return { externalId };
}

function testMessageAdapter(db: DatabaseService, kind: MessageChannel): MessageAdapter {
  return {
    kind,
    provider: 'test',
    send: (tenantId, msg) => record(db, tenantId, kind, msg.to, msg.text, { conversation_id: msg.conversationId, subject: msg.subject ?? null }),
  };
}

/** Our own website chat: the visitor's browser reads replies from the conversation itself, so "sending" is storing. */
function ownWebsiteChat(): WebsiteChatAdapter {
  return { kind: 'website_chat', provider: 'own', send: async () => ({ externalId: `chat-${randomUUID()}` }) };
}

/** The adapters each channel can use, by provider. Real providers are added here when they are chosen. */
@Injectable()
export class ChannelAdapters {
  private readonly messages: Record<MessageChannel, Record<string, MessageAdapter>>;
  private readonly telephony: Record<string, TelephonyAdapter>;

  constructor(private db: DatabaseService) {
    this.messages = {
      email: { test: testMessageAdapter(db, 'email') },
      whatsapp: { test: testMessageAdapter(db, 'whatsapp') },
      sms: { test: testMessageAdapter(db, 'sms') },
      instagram: { test: testMessageAdapter(db, 'instagram') },
      facebook: { test: testMessageAdapter(db, 'facebook') },
      website_chat: { own: ownWebsiteChat(), test: testMessageAdapter(db, 'website_chat') },
    };
    this.telephony = {
      test: { kind: 'telephony', provider: 'test', placeCall: (tenantId, call) => record(db, tenantId, 'telephony', call.to, null, { user_id: call.userId, action: 'place_call' }) },
    };
  }

  /** The providers a channel can be set to, for the settings screen. Only the test provider exists until a company is chosen. */
  providers(kind: ChannelKind): { id: string; label: string }[] {
    if (kind === 'website_chat') return [{ id: 'own', label: 'Our website chat' }, { id: 'test', label: 'Test (no real sending)' }];
    return [{ id: 'test', label: 'Test (no real sending)' }];
  }

  message(kind: MessageChannel, provider: string | null): MessageAdapter | null {
    return provider ? (this.messages[kind]?.[provider] ?? null) : null;
  }
  phone(provider: string | null): TelephonyAdapter | null {
    return provider ? (this.telephony[provider] ?? null) : null;
  }
}
