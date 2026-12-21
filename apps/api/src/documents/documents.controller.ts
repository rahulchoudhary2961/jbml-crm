import { Body, Controller, Delete, Get, Header, HttpException, HttpStatus, Param, Post, Put, Query, Req, Res, StreamableFile, UseGuards, Request as NestRequest } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthGuard } from '../auth/auth.guard.js';
import { DocumentSettingsService, MAX_IMAGE_BYTES } from './document-settings.service.js';
import { DocumentsService } from './documents.service.js';
import { readBody } from './raw-body.js';
import { MAX_FILE_BYTES } from './storage.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

function send(res: Response, f: { data: Buffer; contentType: string; filename?: string }, inline = false) {
  res.setHeader('Content-Type', f.contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  if (f.filename) res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${f.filename.replace(/[^\w.-]+/g, '_')}"`);
  return new StreamableFile(f.data);
}

/** Documents made from templates on deals, quotes and invoices (CRM-40). */
@Controller('documents')
@UseGuards(AuthGuard)
export class DocumentsController {
  constructor(private docs: DocumentsService, private settings: DocumentSettingsService) {}

  @Get('templates')
  templates(@NestRequest() req: any, @Query('record_type') type?: string) {
    return this.docs.templates(ctx(req), type);
  }

  /** Fills a template from a record. With `content`, only draws the person's edited text again. */
  @Post('preview')
  preview(@NestRequest() req: any, @Body() body: any) {
    return this.docs.preview(ctx(req), body ?? {});
  }

  @Post()
  save(@NestRequest() req: any, @Body() body: any) {
    return this.docs.save(ctx(req), body ?? {});
  }

  @Get()
  list(@NestRequest() req: any, @Query('record_type') type?: string, @Query('record_id') recordId?: string) {
    return this.docs.list(ctx(req), type, recordId);
  }

  // ---- settings (the "CRM settings" right) ----

  @Get('admin/templates')
  adminTemplates(@NestRequest() req: any) {
    return this.settings.listTemplates(ctx(req));
  }
  @Post('admin/templates')
  createTemplate(@NestRequest() req: any, @Body() body: any) {
    return this.settings.createTemplate(ctx(req), body ?? {});
  }
  @Put('admin/templates/:id')
  updateTemplate(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.settings.updateTemplate(ctx(req), id, body ?? {});
  }
  @Delete('admin/templates/:id')
  deleteTemplate(@NestRequest() req: any, @Param('id') id: string) {
    return this.settings.deleteTemplate(ctx(req), id);
  }
  @Post('admin/templates/:id/docx')
  async uploadDocx(@NestRequest() req: Request & { tenantId: string; userId: string }, @Param('id') id: string) {
    return this.settings.uploadDocx(ctx(req), id, await readBody(req, MAX_FILE_BYTES));
  }
  @Get('admin/templates/:id/docx')
  async templateDocx(@NestRequest() req: any, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return send(res, await this.settings.templateDocx(ctx(req), id));
  }

  @Get('admin/company')
  company(@NestRequest() req: any) {
    return this.settings.company(ctx(req));
  }
  @Post('admin/bank-accounts')
  addAccount(@NestRequest() req: any, @Body() body: any) {
    return this.settings.addAccount(ctx(req), body ?? {});
  }
  @Put('admin/bank-accounts/:id')
  updateAccount(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.settings.updateAccount(ctx(req), id, body ?? {});
  }
  @Delete('admin/bank-accounts/:id')
  deleteAccount(@NestRequest() req: any, @Param('id') id: string) {
    return this.settings.deleteAccount(ctx(req), id);
  }
  @Put('admin/signatory')
  signatory(@NestRequest() req: any, @Body() body: any) {
    return this.settings.setSignatory(ctx(req), body?.signatory);
  }
  @Put('admin/assets/:kind')
  async setAsset(@NestRequest() req: Request & { tenantId: string; userId: string }, @Param('kind') kind: string) {
    return this.settings.setAsset(ctx(req), kind, await readBody(req, MAX_IMAGE_BYTES + 1));
  }
  @Delete('admin/assets/:kind')
  clearAsset(@NestRequest() req: any, @Param('kind') kind: string) {
    return this.settings.clearAsset(ctx(req), kind);
  }
  @Get('admin/assets/:kind')
  async asset(@NestRequest() req: any, @Param('kind') kind: string, @Res({ passthrough: true }) res: Response) {
    return send(res, await this.settings.asset(ctx(req), kind));
  }

  // ---- one document ----

  @Get(':id/file')
  async file(@NestRequest() req: any, @Param('id') id: string, @Query('format') format: string, @Res({ passthrough: true }) res: Response) {
    return send(res, await this.docs.file(ctx(req), id, format), format !== 'docx');
  }

  @Put(':id/link')
  link(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.docs.setLink(ctx(req), id, body?.enabled);
  }

  @Delete(':id')
  remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.docs.remove(ctx(req), id);
  }
}

const hits = new Map<string, number[]>();
function rateLimit(key: string) {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= 30) throw new HttpException('Too many requests. Please try again in a minute.', HttpStatus.TOO_MANY_REQUESTS);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) hits.clear();
}

/** The public link to a saved document's PDF. No sign-in; the long random token is the only key. */
@Controller('public/documents')
export class PublicDocumentsController {
  constructor(private docs: DocumentsService) {}

  @Get(':token')
  @Header('Referrer-Policy', 'no-referrer')
  async pdf(@Req() req: Request, @Param('token') token: string, @Res({ passthrough: true }) res: Response) {
    // Counted before the lookup, so guessing tokens is slowed down as much as asking for a real one.
    rateLimit(String(req.headers['x-forwarded-for'] ?? req.ip));
    return send(res, await this.docs.publicPdf(token), true);
  }
}
