import { Body, Controller, Get, Param, Post, Put, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { DatabaseService } from '../database/database.service.js';
import { getObservers, openRecordChat, setObservers, type ObservedType } from './observers.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Observers and the discussion chat of one record (CRM-25, COL-03). Many at once: each list's own bulk action "observers". */
@Controller('record-observers/:type/:id')
@UseGuards(AuthGuard)
export class ObserversController {
  constructor(private db: DatabaseService) {}

  @Get()
  async list(@NestRequest() req: any, @Param('type') type: ObservedType, @Param('id') id: string) {
    return { observers: await getObservers(this.db, ctx(req), type, id) };
  }

  @Put()
  async set(@NestRequest() req: any, @Param('type') type: ObservedType, @Param('id') id: string, @Body() body: { user_ids?: unknown }) {
    return { observers: await setObservers(this.db, ctx(req), type, id, body?.user_ids) };
  }

  @Post('chat')
  chat(@NestRequest() req: any, @Param('type') type: ObservedType, @Param('id') id: string) {
    return openRecordChat(this.db, ctx(req), type, id);
  }
}
