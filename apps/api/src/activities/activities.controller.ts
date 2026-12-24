import { Body, Controller, Delete, Get, Param, Post, Put, Query, Res, UseGuards, Request as NestRequest } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthGuard } from '../auth/auth.guard.js';
import { readBody } from '../documents/raw-body.js';
import { sendFile } from '../documents/send-file.js';
import { MAX_FILE_BYTES } from '../documents/storage.js';
import { ActivitiesService } from './activities.service.js';
import { ActivityFilesService } from './activity-files.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Activities on leads, deals, contacts, companies and quotes or invoices (CRM-31). */
@Controller('crm-activities')
@UseGuards(AuthGuard)
export class ActivitiesController {
  constructor(
    private activities: ActivitiesService,
    private files: ActivityFilesService
  ) {}

  @Get()
  async list(@NestRequest() req: any, @Query('type') type?: string, @Query('id') id?: string) {
    return this.activities.list(ctx(req), type, id);
  }

  @Post()
  async create(@NestRequest() req: any, @Body() body: any) {
    return this.activities.create(ctx(req), body ?? {});
  }

  /** Dragging a card in the Activities view (CRM-33). */
  @Post('move')
  async move(@NestRequest() req: any, @Body() body: any) {
    return this.activities.moveToBucket(ctx(req), body ?? {});
  }

  @Put(':id')
  async update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.activities.update(ctx(req), id, body ?? {});
  }

  @Post(':id/complete')
  async complete(@NestRequest() req: any, @Param('id') id: string) {
    return this.activities.complete(ctx(req), id);
  }

  @Post(':id/postpone')
  async postpone(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.activities.postpone(ctx(req), id, body ?? {});
  }

  @Delete(':id')
  async remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.activities.remove(ctx(req), id);
  }

  /** A file for the activity: its bytes are the request's body (up to 5 MB), its name and type are in the address. */
  @Post(':id/files')
  async addFile(@NestRequest() req: Request & { tenantId: string; userId: string }, @Param('id') id: string, @Query('name') name?: string, @Query('type') type?: string) {
    return this.files.add(ctx(req), id, { name, type }, await readBody(req, MAX_FILE_BYTES));
  }

  // Every type is taken, HTML and SVG too: a file is only ever sent as an attachment, to a request with a signed-in person's headers, so none can open as a page here.
  @Get(':id/files/:fileId')
  async file(@NestRequest() req: any, @Param('id') id: string, @Param('fileId') fileId: string, @Res({ passthrough: true }) res: Response) {
    return sendFile(res, await this.files.read(ctx(req), id, fileId));
  }

  @Delete(':id/files/:fileId')
  async removeFile(@NestRequest() req: any, @Param('id') id: string, @Param('fileId') fileId: string) {
    return this.files.remove(ctx(req), id, fileId);
  }
}
