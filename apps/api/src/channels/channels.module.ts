import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { LeadsModule } from '../leads/leads.module.js';
import { ContactsModule } from '../contacts/contacts.module.js';
import { DealsModule } from '../deals/deals.module.js';
import { AssignmentRulesModule } from '../assignment-rules/assignment-rules.module.js';
import { ExceptionsModule } from '../exceptions/exceptions.module.js';
import { NotificationsModule } from '../collab/notifications.module.js';
import { ChannelAdapters } from './adapters.js';
import { ChannelEvents } from './channel-events.js';
import { RecordRouter } from './record-router.js';
import { ChannelsService } from './channels.service.js';
import { InboxService } from './inbox.service.js';
import { CallsService } from './calls.service.js';
import { PublicChatService } from './public-chat.service.js';
import { CallsController, ChannelsController, InboxController, PublicChatController } from './channels.controller.js';

/**
 * Channels (phase 9): the unified inbox (CRM-13), our website chat plus Instagram and Facebook (CRM-14) and telephony (CRM-15), each
 * behind a provider interface with a test provider. ChannelEvents is exported for the automation engine's triggers.
 */
@Module({
  imports: [DatabaseModule, AuthModule, LeadsModule, ContactsModule, DealsModule, AssignmentRulesModule, ExceptionsModule, NotificationsModule],
  controllers: [ChannelsController, InboxController, CallsController, PublicChatController],
  providers: [ChannelAdapters, ChannelEvents, RecordRouter, ChannelsService, InboxService, CallsService, PublicChatService],
  exports: [ChannelEvents, InboxService, CallsService],
})
export class ChannelsModule {}
