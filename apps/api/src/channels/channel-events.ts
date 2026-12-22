import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { ChannelKind } from './adapters.js';

/** The lead or deal a channel event belongs to, if any. */
export type EventRecord = { type: 'lead' | 'deal'; id: string } | null;

/**
 * Channel events, for the automation engine's triggers (phase 7 "Communication" triggers: Track customer's initial message, Track
 * customer messages, Track chat accepted event / time, Track incoming email, Track inbound / outbound / missed call). Every event is
 * sent after its change is saved; a listener that fails is logged and never undoes the change.
 */
export type ChannelEvent =
  | { name: 'customer.initial_message'; tenantId: string; conversationId: string; channel: ChannelKind; messageId: string; text: string; record: EventRecord }
  | { name: 'customer.message'; tenantId: string; conversationId: string; channel: ChannelKind; messageId: string; text: string; record: EventRecord; first: boolean }
  | { name: 'email.incoming'; tenantId: string; conversationId: string; messageId: string; from: string; subject: string | null; text: string; record: EventRecord }
  | { name: 'chat.accepted'; tenantId: string; conversationId: string; channel: ChannelKind; userId: string; secondsToAccept: number; record: EventRecord }
  | { name: 'message.outgoing'; tenantId: string; conversationId: string; channel: ChannelKind; messageId: string; userId: string | null; text: string; record: EventRecord }
  | { name: 'call.inbound'; tenantId: string; callId: string; from: string; to: string; status: 'answered' | 'missed'; durationSeconds: number; record: EventRecord }
  | { name: 'call.missed'; tenantId: string; callId: string; from: string; to: string; record: EventRecord }
  | { name: 'call.outbound'; tenantId: string; callId: string; to: string; userId: string; record: EventRecord };
export type ChannelEventName = ChannelEvent['name'];

export interface ChannelEventListener {
  handle(event: ChannelEvent): Promise<void> | void;
}
/** Listeners are provided under this token (the automation engine adds its own at merge). */
export const CHANNEL_EVENT_LISTENERS = Symbol('CHANNEL_EVENT_LISTENERS');

/** Until the automation engine listens, events are only logged. */
export class LoggingChannelListener implements ChannelEventListener {
  private readonly log = new Logger('ChannelEvents');
  handle(event: ChannelEvent) {
    this.log.debug(`${event.name} (${event.tenantId})`);
  }
}

/** The hook: services call these methods; every listener hears each event. */
@Injectable()
export class ChannelEvents {
  private readonly log = new Logger(ChannelEvents.name);
  private readonly listeners: ChannelEventListener[];
  /** The last events, newest last, for tests (at most 200). */
  readonly recent: ChannelEvent[] = [];

  constructor(@Optional() @Inject(CHANNEL_EVENT_LISTENERS) listeners?: ChannelEventListener[]) {
    this.listeners = listeners?.length ? listeners : [new LoggingChannelListener()];
  }

  async emit(event: ChannelEvent): Promise<void> {
    this.recent.push(event);
    if (this.recent.length > 200) this.recent.shift();
    for (const l of this.listeners) {
      try {
        await l.handle(event);
      } catch (err) {
        this.log.error(`A listener failed on ${event.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  onCustomerMessage(e: Omit<Extract<ChannelEvent, { name: 'customer.message' }>, 'name'>) {
    return this.emit({ name: 'customer.message', ...e });
  }
  onInitialMessage(e: Omit<Extract<ChannelEvent, { name: 'customer.initial_message' }>, 'name'>) {
    return this.emit({ name: 'customer.initial_message', ...e });
  }
  onIncomingEmail(e: Omit<Extract<ChannelEvent, { name: 'email.incoming' }>, 'name'>) {
    return this.emit({ name: 'email.incoming', ...e });
  }
  onChatAccepted(e: Omit<Extract<ChannelEvent, { name: 'chat.accepted' }>, 'name'>) {
    return this.emit({ name: 'chat.accepted', ...e });
  }
  onOutgoingMessage(e: Omit<Extract<ChannelEvent, { name: 'message.outgoing' }>, 'name'>) {
    return this.emit({ name: 'message.outgoing', ...e });
  }
  onInboundCall(e: Omit<Extract<ChannelEvent, { name: 'call.inbound' }>, 'name'>) {
    return this.emit({ name: 'call.inbound', ...e });
  }
  onMissedCall(e: Omit<Extract<ChannelEvent, { name: 'call.missed' }>, 'name'>) {
    return this.emit({ name: 'call.missed', ...e });
  }
  onOutboundCall(e: Omit<Extract<ChannelEvent, { name: 'call.outbound' }>, 'name'>) {
    return this.emit({ name: 'call.outbound', ...e });
  }
}
