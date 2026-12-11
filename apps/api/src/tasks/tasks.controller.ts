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
import { AuthGuard } from '../auth/auth.guard.js';
import { TasksService } from './tasks.service.js';
import { ProjectsService } from './projects.service.js';
import { PeopleService } from './people.service.js';

// The acting user always comes from the session (set by AuthGuard), never from the body.
const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

@Controller('people')
@UseGuards(AuthGuard)
export class PeopleController {
  constructor(private people: PeopleService) {}

  @Get()
  async list(@NestRequest() req: any) {
    return { people: await this.people.list(req.tenantId, req.userId), me: req.userId };
  }
}

@Controller('tasks')
@UseGuards(AuthGuard)
export class TasksController {
  constructor(private tasks: TasksService) {}

  @Get()
  async list(
    @NestRequest() req: any,
    @Query('view') view?: string,
    @Query('filter') filter?: string,
    @Query('project_id') projectId?: string,
    @Query('search') search?: string,
    @Query('skip') skip?: string,
    @Query('take') take?: string
  ) {
    return this.tasks.listTasks(ctx(req), {
      view,
      filter,
      project_id: projectId,
      search,
      skip: skip ? parseInt(skip, 10) || 0 : 0,
      take: take ? parseInt(take, 10) || 100 : 100,
    });
  }

  @Post()
  async create(@NestRequest() req: any, @Body() body: any) {
    return this.tasks.createTask(ctx(req), body);
  }

  @Get(':id')
  async get(@NestRequest() req: any, @Param('id') id: string) {
    return this.tasks.getTask(ctx(req), id);
  }

  @Put(':id')
  async update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.tasks.updateTask(ctx(req), id, body);
  }

  @Delete(':id')
  async remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.tasks.deleteTask(ctx(req), id);
  }

  @Post(':id/move')
  async move(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.tasks.moveTask(ctx(req), id, body);
  }

  @Put(':id/participants')
  async participants(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.tasks.setParticipants(ctx(req), id, body);
  }

  @Post(':id/checklist')
  async addChecklist(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.tasks.addChecklistItem(ctx(req), id, body);
  }

  @Put(':id/checklist/:itemId')
  async updateChecklist(
    @NestRequest() req: any,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
    @Body() body: any
  ) {
    return this.tasks.updateChecklistItem(ctx(req), id, itemId, body);
  }

  @Delete(':id/checklist/:itemId')
  async deleteChecklist(@NestRequest() req: any, @Param('id') id: string, @Param('itemId') itemId: string) {
    return this.tasks.deleteChecklistItem(ctx(req), id, itemId);
  }

  @Post(':id/comments')
  async comment(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.tasks.addComment(ctx(req), id, body);
  }
}

@Controller('projects')
@UseGuards(AuthGuard)
export class ProjectsController {
  constructor(private projects: ProjectsService) {}

  @Get()
  async list(@NestRequest() req: any) {
    return { projects: await this.projects.listProjects(ctx(req)) };
  }

  @Post()
  async create(@NestRequest() req: any, @Body() body: any) {
    return this.projects.createProject(ctx(req), body);
  }

  @Get(':id')
  async get(@NestRequest() req: any, @Param('id') id: string) {
    return this.projects.getProject(ctx(req), id);
  }

  @Put(':id')
  async update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.projects.updateProject(ctx(req), id, body);
  }

  @Delete(':id')
  async remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.projects.deleteProject(ctx(req), id);
  }

  @Get(':id/board')
  async board(@NestRequest() req: any, @Param('id') id: string) {
    return this.projects.getBoard(ctx(req), id);
  }

  @Post(':id/members')
  async addMember(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.projects.addMember(ctx(req), id, body);
  }

  @Delete(':id/members/:userId')
  async removeMember(@NestRequest() req: any, @Param('id') id: string, @Param('userId') userId: string) {
    return this.projects.removeMember(ctx(req), id, userId);
  }

  @Post(':id/stages')
  async addStage(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.projects.addStage(ctx(req), id, body);
  }

  @Put(':id/stages/:stageId')
  async updateStage(
    @NestRequest() req: any,
    @Param('id') id: string,
    @Param('stageId') stageId: string,
    @Body() body: any
  ) {
    return this.projects.updateStage(ctx(req), id, stageId, body);
  }

  @Delete(':id/stages/:stageId')
  async deleteStage(@NestRequest() req: any, @Param('id') id: string, @Param('stageId') stageId: string) {
    return this.projects.deleteStage(ctx(req), id, stageId);
  }
}
