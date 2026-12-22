import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { LeadsModule } from '../leads/leads.module.js';
import { ContactsModule } from '../contacts/contacts.module.js';
import { DealsModule } from '../deals/deals.module.js';
import { AssignmentRulesModule } from '../assignment-rules/assignment-rules.module.js';
import { ExceptionsModule } from '../exceptions/exceptions.module.js';
import { NotificationsModule } from '../collab/notifications.module.js';
import { AutomationModule } from '../automation/automation.module.js';
import { AutomationChannelListener } from '../automation/channel-listener.js';
import { ChannelAdapters } from './adapters.js';
import { CHANNEL_EVENT_LISTENERS, ChannelEvents } from './channel-events.js';
import { RecordRouter } from './record-router.js';
import { ChannelsService } from './channels.service.js';
import { InboxService } from './inbox.service.js';
import { CallsService } from './calls.service.js';
import { PublicChatService } from './public-chat.service.js';
import { CallsController, ChannelsController, InboxController, PublicChatController } from './channels.controller.js';

/**
 * Channels (phase 9): the unified inbox (CRM-13), our website chat plus Instagram and Facebook (CRM-14) and telephony (CRM-15), each
 * behind a provider interface with a test provider. ChannelEvents is exported for the automation engine's triggers.
 *
 * AutomationModule's listener is registered under CHANNEL_EVENT_LISTENERS here (not the other way round) so AutomationModule never
 * has to import ChannelsModule: it turns channel events into the automation triggers the catalogue already names (CRM-44/45/36).
 */
@Module({
  imports: [DatabaseModule, AuthModule, LeadsModule, ContactsModule, DealsModule, AssignmentRulesModule, ExceptionsModule, NotificationsModule, AutomationModule],
  controllers: [ChannelsController, InboxController, CallsController, PublicChatController],
  providers: [
    ChannelAdapters,
    ChannelEvents,
    RecordRouter,
    ChannelsService,
    InboxService,
    CallsService,
    PublicChatService,
    { provide: CHANNEL_EVENT_LISTENERS, useFactory: (l: AutomationChannelListener) => [l], inject: [AutomationChannelListener] },
  ],
  exports: [ChannelEvents, InboxService, CallsService],
})
export class ChannelsModule {}
