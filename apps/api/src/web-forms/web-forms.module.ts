import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { ContactsModule } from '../contacts/contacts.module.js';
import { DealsModule } from '../deals/deals.module.js';
import { LeadsModule } from '../leads/leads.module.js';
import { InvoicesModule } from '../invoices/invoices.module.js';
import { AssignmentRulesModule } from '../assignment-rules/assignment-rules.module.js';
import { NotificationsModule } from '../collab/notifications.module.js';
import { RecordTypesModule } from '../record-types/record-types.module.js';
import { PersonalLinksService } from './personal-links.service.js';
import { PublicFormsController, WebFormsController } from './web-forms.controller.js';
import { PublicFormsService } from './public-forms.service.js';
import { WebFormsService } from './web-forms.service.js';
import { CAPTCHA_VERIFIER, GoogleCaptchaVerifier } from './recaptcha.js';

/** Web forms (CRM-01, phase 5): the builder, and the public page's submissions. */
@Module({
  imports: [DatabaseModule, AuthModule, ContactsModule, DealsModule, LeadsModule, InvoicesModule, AssignmentRulesModule, NotificationsModule, RecordTypesModule],
  controllers: [WebFormsController, PublicFormsController],
  providers: [WebFormsService, PublicFormsService, PersonalLinksService, { provide: CAPTCHA_VERIFIER, useClass: GoogleCaptchaVerifier }],
})
export class WebFormsModule {}
