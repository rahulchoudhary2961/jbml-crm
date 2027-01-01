import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Req, Res, UseGuards, Request as NestRequest } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthGuard } from '../auth/auth.guard.js';
import { GuestAllowed } from '../auth/guest-allowed.js';
import { readBody } from '../documents/raw-body.js';
import { sendFile } from '../documents/send-file.js';
import { MAX_FILE_BYTES } from '../documents/storage.js';
import { ProjectContentService } from './project-content.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** What is inside a project besides tasks and chats: its feed, calendar and files (TSK-18). */
@Controller('projects/:id')
@UseGuards(AuthGuard)
export class ProjectContentController {
  constructor(private content: ProjectContentService) {}

  @Get('posts')
  @GuestAllowed()
  feed(@NestRequest() req: any, @Param('id') id: string, @Query() q: any) {
    return this.content.feed(ctx(req), id, q);
  }
  @Post('posts')
  @GuestAllowed()
  addPost(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.content.addPost(ctx(req), id, body);
  }
  @Patch('posts/:postId')
  @GuestAllowed()
  changePost(@NestRequest() req: any, @Param('id') id: string, @Param('postId') postId: string, @Body() body: any) {
    return this.content.changePost(ctx(req), id, postId, body);
  }
  @Delete('posts/:postId')
  @GuestAllowed()
  removePost(@NestRequest() req: any, @Param('id') id: string, @Param('postId') postId: string) {
    return this.content.removePost(ctx(req), id, postId);
  }
  @Post('posts/:postId/comments')
  @GuestAllowed()
  addComment(@NestRequest() req: any, @Param('id') id: string, @Param('postId') postId: string, @Body() body: any) {
    return this.content.addComment(ctx(req), id, postId, body);
  }
  @Patch('posts/:postId/comments/:commentId')
  @GuestAllowed()
  changeComment(@NestRequest() req: any, @Param('id') id: string, @Param('postId') postId: string, @Param('commentId') commentId: string, @Body() body: any) {
    return this.content.changeComment(ctx(req), id, postId, commentId, body);
  }
  @Delete('posts/:postId/comments/:commentId')
  @GuestAllowed()
  removeComment(@NestRequest() req: any, @Param('id') id: string, @Param('postId') postId: string, @Param('commentId') commentId: string) {
    return this.content.removeComment(ctx(req), id, postId, commentId);
  }

  @Get('meetings')
  @GuestAllowed()
  meetings(@NestRequest() req: any, @Param('id') id: string, @Query() q: any) {
    return this.content.meetings(ctx(req), id, q);
  }
  @Post('meetings')
  addMeeting(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.content.addMeeting(ctx(req), id, body);
  }
  @Get('meetings/:meetingId')
  @GuestAllowed()
  meeting(@NestRequest() req: any, @Param('id') id: string, @Param('meetingId') meetingId: string) {
    return this.content.getMeeting(ctx(req), id, meetingId);
  }
  @Patch('meetings/:meetingId')
  changeMeeting(@NestRequest() req: any, @Param('id') id: string, @Param('meetingId') meetingId: string, @Body() body: any) {
    return this.content.changeMeeting(ctx(req), id, meetingId, body);
  }
  @Put('meetings/:meetingId/answer')
  @GuestAllowed()
  answer(@NestRequest() req: any, @Param('id') id: string, @Param('meetingId') meetingId: string, @Body() body: any) {
    return this.content.answer(ctx(req), id, meetingId, body);
  }
  @Delete('meetings/:meetingId')
  removeMeeting(@NestRequest() req: any, @Param('id') id: string, @Param('meetingId') meetingId: string) {
    return this.content.removeMeeting(ctx(req), id, meetingId);
  }

  @Get('files')
  @GuestAllowed()
  files(@NestRequest() req: any, @Param('id') id: string) {
    return this.content.files(ctx(req), id);
  }
  @Post('files')
  @GuestAllowed()
  async addFile(@Req() req: Request & { tenantId: string; userId: string }, @Param('id') id: string, @Query() q: { name?: string; type?: string }) {
    return this.content.addFile(ctx(req), id, q, await readBody(req, MAX_FILE_BYTES));
  }
  @Get('files/:fileId')
  @GuestAllowed()
  async file(@NestRequest() req: any, @Param('id') id: string, @Param('fileId') fileId: string, @Res({ passthrough: true }) res: Response) {
    return sendFile(res, await this.content.readFile(ctx(req), id, fileId));
  }
  @Delete('files/:fileId')
  @GuestAllowed()
  removeFile(@NestRequest() req: any, @Param('id') id: string, @Param('fileId') fileId: string) {
    return this.content.removeFile(ctx(req), id, fileId);
  }
}
