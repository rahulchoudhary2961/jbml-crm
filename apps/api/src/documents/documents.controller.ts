import { Body, Controller, Delete, Get, Header, HttpException, HttpStatus, NotFoundException, Param, Post, Put, Query, Req, Res, UseGuards, Request as NestRequest } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthGuard } from '../auth/auth.guard.js';
import { DocumentSettingsService, MAX_IMAGE_BYTES } from './document-settings.service.js';
import { DocumentsService } from './documents.service.js';
import { readBody } from './raw-body.js';
import { sendFile } from './send-file.js';
import { MAX_FILE_BYTES } from './storage.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Documents made from templates on deals, quotes and invoices (CRM-40). */
@Controller('documents')
@UseGuards(AuthGuard)
export class DocumentsController {
  constructor(private docs: DocumentsService, private settings: DocumentSettingsService) {}

  @Get('templates')
  templates(@NestRequest() req: any, @Query('record_type') type?: string, @Query('record_id') id?: string) {
    return this.docs.templates(ctx(req), type, id);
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
    return sendFile(res, await this.settings.templateDocx(ctx(req), id));
  }

  @Get('admin/company')
  company(@NestRequest() req: any, @Query('own_company_id') own?: string) {
    return this.settings.company(ctx(req), own);
  }
  @Get('admin/bank-accounts')
  allAccounts(@NestRequest() req: any) {
    return this.settings.allAccounts(ctx(req));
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
    return this.settings.setSignatory(ctx(req), body?.signatory, body?.own_company_id);
  }
  @Put('admin/assets/:kind')
  async setAsset(@NestRequest() req: Request & { tenantId: string; userId: string }, @Param('kind') kind: string, @Query('own_company_id') own?: string) {
    return this.settings.setAsset(ctx(req), kind, await readBody(req, MAX_IMAGE_BYTES + 1), own);
  }
  @Delete('admin/assets/:kind')
  clearAsset(@NestRequest() req: any, @Param('kind') kind: string, @Query('own_company_id') own?: string) {
    return this.settings.clearAsset(ctx(req), kind, own);
  }
  @Get('admin/assets/:kind')
  async asset(@NestRequest() req: any, @Param('kind') kind: string, @Query('own_company_id') own: string | undefined, @Res({ passthrough: true }) res: Response) {
    return sendFile(res, await this.settings.asset(ctx(req), kind, own));
  }

  // ---- one document ----

  @Get(':id/file')
  async file(@NestRequest() req: any, @Param('id') id: string, @Query('format') format: string, @Res({ passthrough: true }) res: Response) {
    return sendFile(res, await this.docs.file(ctx(req), id, format), format !== 'docx');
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
/** At most so many requests a minute from one address. A visit to a document's page asks for several things, so each kind is counted apart. */
function rateLimit(req: Request, kind: string, most: number) {
  const key = `${kind}:${String(req.headers['x-forwarded-for'] ?? req.ip)}`;
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= most) throw new HttpException('Too many requests. Please try again in a minute.', HttpStatus.TOO_MANY_REQUESTS);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) hits.clear();
}

/**
 * A shared document. No sign-in; the long random token is the only key. Requests are counted before the lookup, so guessing tokens is slowed
 * down as much as asking for a real one.
 */
@Controller('public/documents')
export class PublicDocumentsController {
  constructor(private docs: DocumentsService) {}

  /** The PDF. Links made before there was a page lead straight here. The page (/d/:token in the web app) adds page=1, and download=1 for its Download button. */
  @Get(':token')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  async pdf(@Req() req: Request, @Param('token') token: string, @Query('page') page: string | undefined, @Query('download') download: string | undefined, @Res({ passthrough: true }) res: Response) {
    const fromPage = page === '1';
    if (fromPage) rateLimit(req, 'pdf of a page', 90);
    else rateLimit(req, 'pdf', 30);
    try {
      return sendFile(res, await this.docs.publicPdf(token, fromPage), download !== '1');
    } catch (err) {
      if (!fromPage || !(err instanceof NotFoundException)) throw err;
      // The link was turned off while its page was still open somewhere: back to the page, which says so in plain words.
      res.status(HttpStatus.FOUND).setHeader('Location', `/d/${encodeURIComponent(token)}`);
    }
  }

  /** What the page shows around the PDF. */
  @Get(':token/page')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  async page(@Req() req: Request, @Param('token') token: string) {
    rateLimit(req, 'page', 60);
    return this.docs.publicPage(token);
  }

  @Get(':token/logo')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  async logo(@Req() req: Request, @Param('token') token: string, @Res({ passthrough: true }) res: Response) {
    rateLimit(req, 'logo', 60);
    return sendFile(res, await this.docs.publicLogo(token), true);
  }
}
