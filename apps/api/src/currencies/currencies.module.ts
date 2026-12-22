import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { CurrenciesController, UnitsController } from './currencies.controller.js';
import { CurrenciesService } from './currencies.service.js';

/** Currencies with exchange rates, and units of measurement (CRM-42). */
@Module({ imports: [DatabaseModule, AuthModule], controllers: [CurrenciesController, UnitsController], providers: [CurrenciesService], exports: [CurrenciesService] })
export class CurrenciesModule {}
