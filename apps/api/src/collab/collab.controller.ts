import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { GuestAllowed } from '../auth/guest-allowed.js';
import { ChatService } from './chat.service.js';
import { NotificationsService } from './notifications.service.js';
import { SearchService } from './search.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Messenger (COL-03, TSK-06), notifications (COL-12) and search (COL-13). */
@Controller()
@UseGuards(AuthGuard)
export class CollabController {
  constructor(
    private chat: ChatService,
    private notifications: NotificationsService,
    private searchService: SearchService
  ) {}

  @Get('chats')
  @GuestAllowed()
  list(@NestRequest() req: any) {
    return this.chat.listChats(ctx(req));
  }

  @Post('chats/direct')
  direct(@NestRequest() req: any, @Body() body: { user_id?: string }) {
    return this.chat.openDirect(ctx(req), body?.user_id ?? '');
  }

  @Post('chats/group')
  group(@NestRequest() req: any, @Body() body: any) {
    return this.chat.createGroup(ctx(req), body);
  }

  @Get('chats/:id/messages')
  @GuestAllowed()
  messages(@NestRequest() req: any, @Param('id') id: string, @Query() q: { before?: string }) {
    return this.chat.getMessages(ctx(req), id, q);
  }

  @Post('chats/:id/messages')
  @GuestAllowed()
  send(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.chat.send(ctx(req), id, body);
  }

  @Post('chats/:id/read')
  @GuestAllowed()
  read(@NestRequest() req: any, @Param('id') id: string) {
    return this.chat.markRead(ctx(req), id);
  }

  @Put('chats/:id/mute')
  @GuestAllowed()
  mute(@NestRequest() req: any, @Param('id') id: string, @Body() body: { muted?: boolean }) {
    return this.chat.setMuted(ctx(req), id, !!body?.muted);
  }

  @Put('chats/:id/auto-delete')
  autoDelete(@NestRequest() req: any, @Param('id') id: string, @Body() body: { hours?: unknown }) {
    return this.chat.setAutoDelete(ctx(req), id, body);
  }

  @Post('chats/:id/members')
  addMembers(@NestRequest() req: any, @Param('id') id: string, @Body() body: { user_ids?: string[]; show_history?: boolean }) {
    return this.chat.addMembers(ctx(req), id, body?.user_ids ?? [], body?.show_history !== false);
  }

  @Delete('chats/:id/members/:userId')
  removeMember(@NestRequest() req: any, @Param('id') id: string, @Param('userId') userId: string) {
    return this.chat.removeMember(ctx(req), id, userId);
  }

  @Post('chats/:id/leave')
  @GuestAllowed()
  leave(@NestRequest() req: any, @Param('id') id: string) {
    return this.chat.leave(ctx(req), id);
  }

  @Put('messages/:id')
  @GuestAllowed()
  edit(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.chat.editMessage(ctx(req), id, body);
  }

  @Post('messages/:id/task')
  @GuestAllowed()
  task(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.chat.taskFromMessage(ctx(req), id, body);
  }

  @Get('notifications')
  @GuestAllowed()
  notificationsList(@NestRequest() req: any) {
    return this.notifications.list(ctx(req));
  }

  @Post('notifications/read')
  @GuestAllowed()
  notificationsRead(@NestRequest() req: any, @Body() body: { ids?: string[] }) {
    return this.notifications.markRead(ctx(req), body?.ids);
  }

  @Get('search')
  search(@NestRequest() req: any, @Query('q') q?: string) {
    return this.searchService.search(ctx(req), q ?? '');
  }
}
