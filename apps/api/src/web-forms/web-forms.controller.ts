import { Body, Controller, Delete, Get, Header, Param, Post, Put, Req, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { PersonalLinksService } from './personal-links.service.js';
import { PublicFormsService } from './public-forms.service.js';
import { WebFormsService } from './web-forms.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Settings → Web forms: build and manage forms (CRM-01). */
@Controller('web-forms')
@UseGuards(AuthGuard)
export class WebFormsController {
  constructor(private forms: WebFormsService, private links: PersonalLinksService) {}

  @Get()
  list(@NestRequest() req: any) {
    return this.forms.list(ctx(req));
  }
  @Get('meta')
  meta(@NestRequest() req: any) {
    return this.forms.meta(ctx(req));
  }
  @Post()
  create(@NestRequest() req: any, @Body() body: any) {
    return this.forms.create(ctx(req), body);
  }
  /** Personal links are made by whoever works with the client, so they need no right to change forms. */
  @Get('personal-links/forms')
  linkForms(@NestRequest() req: any) {
    return this.links.forms(ctx(req));
  }
  @Post('personal-links')
  @Header('Cache-Control', 'no-store')
  link(@NestRequest() req: any, @Body() body: any) {
    return this.links.create(ctx(req), body);
  }
  @Post('bulk')
  bulk(@NestRequest() req: any, @Body() body: any) {
    return this.forms.bulk(ctx(req), body ?? {});
  }
  @Post(':id/reset-counters')
  reset(@NestRequest() req: any, @Param('id') id: string) {
    return this.forms.resetCounters(ctx(req), id);
  }
  @Put('away/:userId')
  away(@NestRequest() req: any, @Param('userId') userId: string, @Body() body: { until?: unknown }) {
    return this.forms.setAway(ctx(req), userId, body?.until);
  }
  @Get(':id')
  get(@NestRequest() req: any, @Param('id') id: string) {
    return this.forms.get(ctx(req), id);
  }
  @Put(':id')
  update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.forms.update(ctx(req), id, body ?? {});
  }
  @Delete(':id')
  remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.forms.remove(ctx(req), id);
  }
  @Post(':id/duplicate')
  duplicate(@NestRequest() req: any, @Param('id') id: string) {
    return this.forms.duplicate(ctx(req), id);
  }
  @Get(':id/submissions')
  submissions(@NestRequest() req: any, @Param('id') id: string) {
    return this.forms.submissions(ctx(req), id);
  }
}

/** The public side of a form: no sign-in. */
@Controller('public/forms')
export class PublicFormsController {
  constructor(private forms: PublicFormsService) {}

  /** The secret of a personal link comes in a header, not in the address, so it stays out of request logs. */
  @Get(':key')
  @Header('Cache-Control', 'no-store')
  info(@Req() req: any, @Param('key') key: string) {
    return this.forms.info(key, req.headers['x-form-personal'], String(req.headers['x-forwarded-for'] ?? req.ip));
  }

  @Post(':key')
  async submit(@Req() req: any, @Param('key') key: string, @Body() body: Record<string, any>) {
    const r: any = await this.forms.submit(key, body ?? {}, String(req.headers['x-forwarded-for'] ?? req.ip));
    // The visitor learns only what happens next, never which record was made.
    return { received: true, after: r.after ?? null };
  }
}
