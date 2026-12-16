import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { CustomFieldsController } from './custom-fields.controller.js';
import { CustomFieldsService } from './custom-fields.service.js';
import { CustomVisibilityInterceptor } from './custom-visibility.interceptor.js';

/** Global, so every record's service can check custom fields without importing this module. */
@Global()
@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [CustomFieldsController],
  providers: [CustomFieldsService, { provide: APP_INTERCEPTOR, useClass: CustomVisibilityInterceptor }],
  exports: [CustomFieldsService],
})
export class CustomFieldsModule {}
