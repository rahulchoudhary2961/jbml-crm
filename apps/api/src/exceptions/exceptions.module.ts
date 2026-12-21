import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { ExceptionsController } from './exceptions.controller.js';
import { ExceptionsService } from './exceptions.service.js';

@Module({ imports: [DatabaseModule, AuthModule], controllers: [ExceptionsController], providers: [ExceptionsService], exports: [ExceptionsService] })
export class ExceptionsModule {}
