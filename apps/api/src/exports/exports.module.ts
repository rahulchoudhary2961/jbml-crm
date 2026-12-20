import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ContactsModule } from '../contacts/contacts.module.js';
import { CustomFieldsModule } from '../custom-fields/custom-fields.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { DealsModule } from '../deals/deals.module.js';
import { InvoicesModule } from '../invoices/invoices.module.js';
import { LeadsModule } from '../leads/leads.module.js';
import { ExportsController } from './exports.controller.js';
import { ExportsService } from './exports.service.js';

@Module({ imports: [DatabaseModule, AuthModule, CustomFieldsModule, LeadsModule, DealsModule, ContactsModule, InvoicesModule], controllers: [ExportsController], providers: [ExportsService] })
export class ExportsModule {}
