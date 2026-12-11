import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { LeadsService } from './leads.service.js';
import { LeadConversionService } from './lead-conversion.service.js';
import { LeadsController } from './leads.controller.js';
import { LeadFormsController, PublicFormsController } from './lead-forms.controller.js';
import { InvoicesModule } from '../invoices/invoices.module.js';
import { AssignmentRulesModule } from '../assignment-rules/assignment-rules.module.js';

@Module({
  imports: [DatabaseModule, AuthModule, InvoicesModule, AssignmentRulesModule],
  providers: [LeadsService, LeadConversionService],
  controllers: [LeadsController, LeadFormsController, PublicFormsController],
})
export class LeadsModule {}
