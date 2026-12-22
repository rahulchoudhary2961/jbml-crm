import { Body, Controller, Delete, Get, Headers, Param, Post, Put, Query, Req, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { ChannelsService } from './channels.service.js';
import { InboxService } from './inbox.service.js';
import { CallsService } from './calls.service.js';
import { PublicChatService } from './public-chat.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });
const ipOf = (req: any) => String(req.headers['x-forwarded-for'] ?? req.ip ?? 'unknown').split(',')[0].trim();

/** Settings → Channels and the website chat widgets. */
@Controller('channels')
@UseGuards(AuthGuard)
export class ChannelsController {
  constructor(private channels: ChannelsService, private inbox: InboxService, private calls: CallsService) {}

  @Get()
  list(@NestRequest() req: any) {
    return this.channels.list(ctx(req));
  }
  @Get('outbox')
  outbox(@NestRequest() req: any, @Query('channel') channel?: string) {
    return this.channels.outbox(ctx(req), channel || undefined);
  }
  @Get('widgets')
  widgets(@NestRequest() req: any) {
    return this.channels.widgets(ctx(req));
  }
  @Post('widgets')
  createWidget(@NestRequest() req: any, @Body() body: any) {
    return this.channels.createWidget(ctx(req), body ?? {});
  }
  @Put('widgets/:id')
  updateWidget(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.channels.updateWidget(ctx(req), id, body ?? {});
  }
  @Delete('widgets/:id')
  removeWidget(@NestRequest() req: any, @Param('id') id: string) {
    return this.channels.removeWidget(ctx(req), id);
  }
  /** Development only: a message or a call "arrives" through a test provider. */
  @Post('simulate')
  simulate(@NestRequest() req: any, @Body() body: any) {
    return body?.channel === 'telephony' ? this.calls.simulate(ctx(req), body ?? {}) : this.inbox.simulate(ctx(req), body ?? {});
  }
  @Put(':kind')
  update(@NestRequest() req: any, @Param('kind') kind: string, @Body() body: any) {
    return this.channels.update(ctx(req), kind, body ?? {});
  }
}

/** The contact center inbox (CRM-13, CRM-14). */
@Controller('inbox')
@UseGuards(AuthGuard)
export class InboxController {
  constructor(private inbox: InboxService) {}

  @Get()
  list(@NestRequest() req: any, @Query() q: Record<string, string>) {
    return this.inbox.list(ctx(req), q);
  }
  @Get('unread')
  unread(@NestRequest() req: any) {
    return this.inbox.unread(ctx(req));
  }
  @Get('record/:type/:id')
  forRecord(@NestRequest() req: any, @Param('type') type: string, @Param('id') id: string) {
    return this.inbox.forRecord(ctx(req), type, id);
  }
  @Get(':id')
  get(@NestRequest() req: any, @Param('id') id: string) {
    return this.inbox.get(ctx(req), id);
  }
  @Post(':id/reply')
  reply(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.inbox.reply(ctx(req), id, body ?? {});
  }
  @Post(':id/accept')
  accept(@NestRequest() req: any, @Param('id') id: string) {
    return this.inbox.accept(ctx(req), id);
  }
  @Put(':id/assign')
  assign(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.inbox.assign(ctx(req), id, body?.user_id);
  }
  @Post(':id/close')
  close(@NestRequest() req: any, @Param('id') id: string) {
    return this.inbox.close(ctx(req), id);
  }
  @Post(':id/reopen')
  reopen(@NestRequest() req: any, @Param('id') id: string) {
    return this.inbox.reopen(ctx(req), id);
  }
  @Put(':id/link')
  link(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.inbox.link(ctx(req), id, body ?? {});
  }
}

/** Telephony (CRM-15): the call log and click to call. */
@Controller('calls')
@UseGuards(AuthGuard)
export class CallsController {
  constructor(private calls: CallsService) {}

  @Get()
  list(@NestRequest() req: any, @Query() q: Record<string, string>) {
    return this.calls.list(ctx(req), q);
  }
  @Post()
  place(@NestRequest() req: any, @Body() body: any) {
    return this.calls.place(ctx(req), body ?? {});
  }
}

/** The website chat, the visitor's side (no sign-in). The token travels in a header, never in the address. */
@Controller('public/chat')
export class PublicChatController {
  constructor(private chat: PublicChatService) {}

  @Get(':key')
  info(@Param('key') key: string) {
    return this.chat.info(key);
  }
  @Post(':key/start')
  start(@Req() req: any, @Param('key') key: string, @Body() body: any) {
    return this.chat.start(key, body ?? {}, ipOf(req));
  }
  @Post(':key/messages')
  send(@Req() req: any, @Param('key') key: string, @Headers('x-chat-token') token: string, @Body() body: any) {
    return this.chat.send(key, { ...body, token: token ?? body?.token }, ipOf(req));
  }
  @Get(':key/messages')
  messages(@Req() req: any, @Param('key') key: string, @Headers('x-chat-token') token: string, @Query('after') after?: string) {
    return this.chat.messages(key, token, after, ipOf(req));
  }
}
