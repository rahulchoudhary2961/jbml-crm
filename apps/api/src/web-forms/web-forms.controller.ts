import { Body, Controller, Delete, Get, Param, Post, Put, Req, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { PublicFormsService } from './public-forms.service.js';
import { WebFormsService } from './web-forms.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Settings → Web forms: build and manage forms (CRM-01). */
@Controller('web-forms')
@UseGuards(AuthGuard)
export class WebFormsController {
  constructor(private forms: WebFormsService) {}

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

  @Get(':key')
  info(@Param('key') key: string) {
    return this.forms.info(key);
  }

  @Post(':key')
  async submit(@Req() req: any, @Param('key') key: string, @Body() body: Record<string, any>) {
    const r: any = await this.forms.submit(key, body ?? {}, String(req.headers['x-forwarded-for'] ?? req.ip));
    // The visitor learns only what happens next, never which record was made.
    return { received: true, after: r.after ?? null };
  }
}
