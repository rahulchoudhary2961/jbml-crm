import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
  Request as NestRequest,
} from '@nestjs/common';
import { ContactsService } from './contacts.service.js';
import { AuthGuard } from '../auth/auth.guard.js';

@Controller('contacts')
@UseGuards(AuthGuard)
export class ContactsController {
  constructor(private contacts: ContactsService) {}

  @Get()
  async list(
    @NestRequest() req: any,
    @Query('company_id') companyId?: string,
    @Query('skip') skip?: string,
    @Query('take') take?: string
  ) {
    return this.contacts.getContacts(req.tenantId, {
      companyId,
      skip: skip ? parseInt(skip) : 0,
      take: take ? parseInt(take) : 50,
    });
  }

  @Post()
  async create(
    @NestRequest() req: any,
    @Body()
    body: {
      company_id?: string;
      first_name: string;
      last_name?: string;
      email?: string;
      phone?: string;
      title?: string;
      department?: string;
    }
  ) {
    return this.contacts.createContact(req.tenantId, body);
  }

  @Get(':id')
  async get(@NestRequest() req: any, @Param('id') id: string) {
    return this.contacts.getContact(req.tenantId, id);
  }

  @Put(':id')
  async update(
    @NestRequest() req: any,
    @Param('id') id: string,
    @Body() body: any
  ) {
    return this.contacts.updateContact(req.tenantId, id, body);
  }

  @Delete(':id')
  async delete(@NestRequest() req: any, @Param('id') id: string) {
    const deleted = await this.contacts.deleteContact(req.tenantId, id);
    return { deleted };
  }
}
