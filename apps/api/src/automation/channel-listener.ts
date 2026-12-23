import { Injectable, Logger } from '@nestjs/common';
import type { ChannelEvent, ChannelEventListener, EventRecord } from '../channels/channel-events.js';
import { AutomationEngine } from './engine.js';

/**
 * Translates channel events (CRM-13/14/15: the unified inbox, website chat, telephony) into the automation triggers the
 * catalogue already names (CRM-44/45/36): "Track customer's initial message", "Track chat accepted event/time", "Track
 * customer messages", and the inbound/missed/outbound call and incoming email triggers that used to wait on "Needs a
 * provider" — our own channel is the provider now. Registered under CHANNEL_EVENT_LISTENERS in channels.module.ts.
 */
@Injectable()
export class AutomationChannelListener implements ChannelEventListener {
  private readonly log = new Logger(AutomationChannelListener.name);

  constructor(private engine: AutomationEngine) {}

  async handle(event: ChannelEvent): Promise<void> {
    const record = (event as { record?: EventRecord }).record ?? null;
    if (!record) return; // No lead or deal to run automation on.
    const ctx = { tenantId: event.tenantId };
    try {
      switch (event.name) {
        case 'customer.initial_message':
          await this.engine.emit(ctx, record.type, record.id, 'chat_first_message', { text: event.text });
          break;
        case 'customer.message':
          await this.engine.emit(ctx, record.type, record.id, 'chat_message', { text: event.text });
          break;
        case 'email.incoming':
          await this.engine.emit(ctx, record.type, record.id, 'email_incoming', { from: event.from, subject: event.subject, text: event.text });
          break;
        case 'chat.accepted': {
          // Two independent triggers from one event: one must not stop the other from running.
          const results = await Promise.allSettled([
            this.engine.emit(ctx, record.type, record.id, 'chat_accepted', { seconds: event.secondsToAccept }),
            this.engine.emit(ctx, record.type, record.id, 'chat_accepted_time', { seconds: event.secondsToAccept }),
          ]);
          for (const r of results) if (r.status === 'rejected') this.log.error(`Could not run automation for chat.accepted: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`);
          break;
        }
        case 'call.inbound':
          if (event.status === 'answered') await this.engine.emit(ctx, record.type, record.id, 'call_inbound', { from: event.from, durationSeconds: event.durationSeconds });
          break;
        case 'call.missed':
          await this.engine.emit(ctx, record.type, record.id, 'call_missed', { from: event.from });
          break;
        case 'call.outbound':
          await this.engine.emit(ctx, record.type, record.id, 'call_outbound', { to: event.to });
          break;
        default:
          break; // message.outgoing and others: no automation trigger named for these yet.
      }
    } catch (err) {
      // A listener failing must not undo the channel write that already committed (see ChannelEvents.emit).
      this.log.error(`Could not run automation for ${event.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
