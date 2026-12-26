import { Body, Controller, Get, Put, Query, Request as NestRequest, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { BoardFieldsService } from './board-fields.service.js';

/** The fields of the boards' quick forms and cards (ADM-13). The service checks who may change whose. */
@Controller('board-fields')
@UseGuards(AuthGuard)
export class BoardFieldsController {
  constructor(private boards: BoardFieldsService) {}
  private ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

  @Get()
  get(@NestRequest() req: any, @Query('entity') entity: string) {
    return this.boards.get(this.ctx(req), entity);
  }

  @Put('me')
  saveMine(@NestRequest() req: any, @Body() body: any) {
    return this.boards.save(this.ctx(req), 'me', body);
  }

  @Put('standard')
  saveStandard(@NestRequest() req: any, @Body() body: any) {
    return this.boards.save(this.ctx(req), 'standard', body);
  }
}
