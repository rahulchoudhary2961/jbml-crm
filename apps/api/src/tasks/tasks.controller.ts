import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Req, Request as NestRequest, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthGuard } from '../auth/auth.guard.js';
import { readBody } from '../documents/raw-body.js';
import { sendFile } from '../documents/send-file.js';
import { MAX_FILE_BYTES } from '../documents/storage.js';
import { DepartmentsService } from './departments.service.js';
import { FlowsService } from './flows.service.js';
import { PeopleService } from './people.service.js';
import { PlannerService } from './planner.service.js';
import { PlanningService } from './planning.service.js';
import { MAX_PICTURE_BYTES, ProjectChatsService } from './project-chats.service.js';
import { ProjectsService } from './projects.service.js';
import { TaskChatService } from './task-chat.service.js';
import { TaskIoService } from './task-io.service.js';
import { TaskRolesService } from './task-roles.service.js';
import { TaskRulesService } from './task-rules.service.js';
import { TaskReportsService } from './task-reports.service.js';
import { TaskTemplatesService } from './task-templates.service.js';
import { TaskTimerService } from './task-timer.service.js';
import { TaskWorkService } from './task-work.service.js';
import { TasksService } from './tasks.service.js';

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
  constructor(private tasks: TasksService, private work: TaskWorkService, private io: TaskIoService, private planning: PlanningService, private timer: TaskTimerService, private chats: TaskChatService) {}

  @Get()
  list(@NestRequest() req: any, @Query() q: Record<string, string>) {
    return this.tasks.listTasks(ctx(req), q);
  }
  @Post()
  create(@NestRequest() req: any, @Body() body: any) {
    return this.tasks.createTask(ctx(req), body);
  }

  // Fixed addresses come before ":id".
  @Get('defaults')
  defaults(@NestRequest() req: any) {
    return this.work.defaults(ctx(req));
  }
  @Get('timer')
  running(@NestRequest() req: any) {
    return this.work.running(ctx(req));
  }
  @Get('export')
  exportTasks(@NestRequest() req: any, @Query() q: Record<string, string>) {
    return this.io.exportTasks(ctx(req), q);
  }
  @Get('gantt')
  gantt(@NestRequest() req: any, @Query('project_id') project_id?: string) {
    return this.planning.gantt(ctx(req), { project_id });
  }
  @Post('import')
  importTasks(@NestRequest() req: any, @Body() body: any) {
    return this.io.importTasks(ctx(req), body);
  }
  @Post('bulk')
  bulk(@NestRequest() req: any, @Body() body: any) {
    return this.work.bulk(ctx(req), body);
  }
  @Post('read-all')
  readAll(@NestRequest() req: any) {
    return this.work.readAll(ctx(req));
  }

  @Get(':id')
  get(@NestRequest() req: any, @Param('id') id: string) {
    return this.tasks.getTask(ctx(req), id);
  }
  @Put(':id')
  update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.tasks.updateTask(ctx(req), id, body);
  }
  @Delete(':id')
  remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.tasks.deleteTask(ctx(req), id);
  }
  @Post(':id/move')
  move(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.tasks.moveTask(ctx(req), id, body);
  }
  @Put(':id/participants')
  participants(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.tasks.setParticipants(ctx(req), id, body);
  }
  @Put(':id/marks')
  mark(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.work.mark(ctx(req), id, body);
  }
  @Post(':id/comments')
  comment(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.tasks.addComment(ctx(req), id, body);
  }

  // The task's chat (TSK-05)
  @Get(':id/chat')
  chat(@NestRequest() req: any, @Param('id') id: string, @Query('before') before?: string) {
    return this.chats.chat(ctx(req), id, { before });
  }
  @Put(':id/comments/:messageId')
  changeMessage(@NestRequest() req: any, @Param('id') id: string, @Param('messageId') messageId: string, @Body() body: any) {
    return this.chats.change(ctx(req), id, messageId, body);
  }
  @Delete(':id/comments/:messageId')
  removeMessage(@NestRequest() req: any, @Param('id') id: string, @Param('messageId') messageId: string) {
    return this.chats.remove(ctx(req), id, messageId);
  }

  // Checklists (TSK-15)
  @Post(':id/checklists')
  addList(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.tasks.addChecklist(ctx(req), id, body);
  }
  @Put(':id/checklists/:listId')
  updateList(@NestRequest() req: any, @Param('id') id: string, @Param('listId') listId: string, @Body() body: any) {
    return this.tasks.updateChecklist(ctx(req), id, listId, body);
  }
  @Delete(':id/checklists/:listId')
  deleteList(@NestRequest() req: any, @Param('id') id: string, @Param('listId') listId: string) {
    return this.tasks.deleteChecklist(ctx(req), id, listId);
  }
  @Post(':id/checklist')
  addChecklist(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.tasks.addChecklistItem(ctx(req), id, body);
  }
  @Put(':id/checklist/:itemId')
  updateChecklist(@NestRequest() req: any, @Param('id') id: string, @Param('itemId') itemId: string, @Body() body: any) {
    return this.tasks.updateChecklistItem(ctx(req), id, itemId, body);
  }
  @Delete(':id/checklist/:itemId')
  deleteChecklist(@NestRequest() req: any, @Param('id') id: string, @Param('itemId') itemId: string) {
    return this.tasks.deleteChecklistItem(ctx(req), id, itemId);
  }

  // Time (TSK-11)
  @Post(':id/timer')
  start(@NestRequest() req: any, @Param('id') id: string) {
    return this.work.startTimer(ctx(req), id);
  }
  @Delete(':id/timer')
  stop(@NestRequest() req: any, @Param('id') id: string) {
    return this.work.stopTimer(ctx(req), id);
  }
  @Post(':id/time')
  addTime(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.work.addTime(ctx(req), id, body);
  }
  @Put(':id/time/:entryId')
  updateTime(@NestRequest() req: any, @Param('id') id: string, @Param('entryId') entryId: string, @Body() body: any) {
    return this.work.updateTime(ctx(req), id, entryId, body);
  }
  @Delete(':id/time/:entryId')
  removeTime(@NestRequest() req: any, @Param('id') id: string, @Param('entryId') entryId: string) {
    return this.work.removeTime(ctx(req), id, entryId);
  }

  // Status summaries (TSK-13)
  @Post(':id/results')
  addResult(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.work.addResult(ctx(req), id, body);
  }
  @Put(':id/results/:resultId')
  updateResult(@NestRequest() req: any, @Param('id') id: string, @Param('resultId') resultId: string, @Body() body: any) {
    return this.work.updateResult(ctx(req), id, resultId, body);
  }
  @Delete(':id/results/:resultId')
  removeResult(@NestRequest() req: any, @Param('id') id: string, @Param('resultId') resultId: string) {
    return this.work.removeResult(ctx(req), id, resultId);
  }

  // Files (TSK-01): the bytes are the request's body (up to 5 MB); the name and type are in the address.
  @Post(':id/files')
  async addFile(@Req() req: Request & { tenantId: string; userId: string }, @Param('id') id: string, @Query() q: { name?: string; type?: string; result_id?: string; item_id?: string; message?: string }) {
    return this.work.addFile(ctx(req), id, q, await readBody(req, MAX_FILE_BYTES));
  }
  // Only ever sent as an attachment, so none can open as a page here.
  @Get(':id/files/:fileId')
  async file(@NestRequest() req: any, @Param('id') id: string, @Param('fileId') fileId: string, @Res({ passthrough: true }) res: Response) {
    return sendFile(res, await this.work.readFile(ctx(req), id, fileId));
  }
  @Delete(':id/files/:fileId')
  removeFile(@NestRequest() req: any, @Param('id') id: string, @Param('fileId') fileId: string) {
    return this.work.removeFile(ctx(req), id, fileId);
  }

  // Reminders (TSK-08) and dependencies (TSK-09)
  @Post(':id/reminders')
  addReminder(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.timer.addReminder(ctx(req), id, body);
  }
  @Delete(':id/reminders/:reminderId')
  removeReminder(@NestRequest() req: any, @Param('id') id: string, @Param('reminderId') reminderId: string) {
    return this.timer.removeReminder(ctx(req), id, reminderId);
  }
  @Post(':id/links')
  link(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.planning.link(ctx(req), id, body);
  }
  @Delete(':id/links/:otherId')
  unlink(@NestRequest() req: any, @Param('id') id: string, @Param('otherId') otherId: string) {
    return this.planning.unlink(ctx(req), id, otherId);
  }
}

/** Every task chat of the person in one list (TSK-05). */
@Controller('task-chats')
@UseGuards(AuthGuard)
export class TaskChatsController {
  constructor(private chats: TaskChatService) {}

  @Get()
  list(@NestRequest() req: any, @Query() q: Record<string, string>) {
    return this.chats.list(ctx(req), q);
  }
  @Get('counter')
  counter(@NestRequest() req: any) {
    return this.chats.counter(ctx(req));
  }
}

/** Tasks in columns, and the person's own Planner (TSK-02). */
@Controller('task-board')
@UseGuards(AuthGuard)
export class TaskBoardController {
  constructor(private planner: PlannerService) {}

  @Get()
  board(@NestRequest() req: any, @Query() q: Record<string, string>) {
    return this.planner.board(ctx(req), q);
  }
  @Get('stages')
  stages(@NestRequest() req: any) {
    return this.planner.stages(ctx(req));
  }
  @Post('stages')
  add(@NestRequest() req: any, @Body() body: any) {
    return this.planner.add(ctx(req), body);
  }
  @Put('stages/:id')
  change(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.planner.change(ctx(req), id, body);
  }
  @Delete('stages/:id')
  remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.planner.remove(ctx(req), id);
  }
  @Put('tasks/:id')
  place(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.planner.place(ctx(req), id, body);
  }
}

/** Automation of tasks: rules and triggers on stages (TSK-21). */
@Controller('task-rules')
@UseGuards(AuthGuard)
export class TaskRulesController {
  constructor(private rules: TaskRulesService) {}

  @Get()
  board(@NestRequest() req: any, @Query() q: any) {
    return this.rules.board(ctx(req), q);
  }
  @Get('runs')
  runs(@NestRequest() req: any, @Query() q: any) {
    return this.rules.runs(ctx(req), q);
  }
  @Post()
  add(@NestRequest() req: any, @Body() body: any) {
    return this.rules.add(ctx(req), body);
  }
  @Put(':id')
  change(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.rules.change(ctx(req), id, body);
  }
  @Delete(':id')
  remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.rules.remove(ctx(req), id);
  }
}

/** Access permissions of tasks (TSK-14). */
@Controller('task-roles')
@UseGuards(AuthGuard)
export class TaskRolesController {
  constructor(private roles: TaskRolesService) {}

  @Get()
  list(@NestRequest() req: any) {
    return this.roles.list(ctx(req));
  }
  @Post()
  create(@NestRequest() req: any, @Body() body: any) {
    return this.roles.create(ctx(req), body);
  }
  @Put(':id')
  update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.roles.update(ctx(req), id, body);
  }
  @Delete(':id')
  remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.roles.remove(ctx(req), id);
  }
}

/** Task templates and recurring tasks (TSK-07). */
@Controller('task-templates')
@UseGuards(AuthGuard)
export class TaskTemplatesController {
  constructor(private templates: TaskTemplatesService) {}

  @Get()
  list(@NestRequest() req: any, @Query('recurring') recurring?: string) {
    return this.templates.list(ctx(req), recurring === undefined ? undefined : recurring === '1');
  }
  @Post()
  create(@NestRequest() req: any, @Body() body: any) {
    return this.templates.create(ctx(req), body);
  }
  @Get('choices')
  choices(@NestRequest() req: any) {
    return this.templates.choices(ctx(req));
  }
  @Get(':id')
  get(@NestRequest() req: any, @Param('id') id: string) {
    return this.templates.get(ctx(req), id);
  }
  @Post(':id/files')
  async addFile(@Req() req: Request & { tenantId: string; userId: string }, @Param('id') id: string, @Query() q: { name?: string; type?: string }) {
    return this.templates.addFile(ctx(req), id, q, await readBody(req, MAX_FILE_BYTES));
  }
  @Get(':id/files/:fileId')
  async file(@NestRequest() req: any, @Param('id') id: string, @Param('fileId') fileId: string, @Res({ passthrough: true }) res: Response) {
    return sendFile(res, await this.templates.readFile(ctx(req), id, fileId));
  }
  @Delete(':id/files/:fileId')
  removeFile(@NestRequest() req: any, @Param('id') id: string, @Param('fileId') fileId: string) {
    return this.templates.removeFile(ctx(req), id, fileId);
  }
  @Put(':id')
  update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.templates.update(ctx(req), id, body);
  }
  @Delete(':id')
  remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.templates.remove(ctx(req), id);
  }
  @Post(':id/tasks')
  use(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.templates.use(ctx(req), id, body);
  }
}

/** Reports on tasks (TSK-11, TSK-12, TSK-19). */
@Controller('task-reports')
@UseGuards(AuthGuard)
export class TaskReportsController {
  constructor(private reports: TaskReportsService) {}

  @Get('time')
  time(@NestRequest() req: any, @Query() q: any) {
    return this.reports.time(ctx(req), q);
  }
  @Get('on-time')
  onTime(@NestRequest() req: any, @Query() q: any) {
    return this.reports.onTime(ctx(req), q);
  }
  @Get('efficiency')
  efficiency(@NestRequest() req: any, @Query() q: any) {
    return this.reports.efficiency(ctx(req), q);
  }
  @Get('efficiency/:userId')
  efficiencyTasks(@NestRequest() req: any, @Param('userId') userId: string, @Query() q: any) {
    return this.reports.efficiencyTasks(ctx(req), userId, q);
  }
}

/** Flows (TSK-20). */
@Controller('task-flows')
@UseGuards(AuthGuard)
export class FlowsController {
  constructor(private flows: FlowsService) {}

  @Get()
  list(@NestRequest() req: any) {
    return this.flows.list(ctx(req));
  }
  @Post()
  create(@NestRequest() req: any, @Body() body: any) {
    return this.flows.save(ctx(req), null, body);
  }
  @Put(':id')
  update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.flows.save(ctx(req), id, body);
  }
  @Delete(':id')
  remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.flows.remove(ctx(req), id);
  }
  @Get(':id/waiting')
  waiting(@NestRequest() req: any, @Param('id') id: string) {
    return this.flows.waiting(ctx(req), id);
  }
  @Post(':id/tasks/:taskId/give')
  give(@NestRequest() req: any, @Param('id') id: string, @Param('taskId') taskId: string, @Body() body: any) {
    return this.flows.give(ctx(req), id, taskId, body);
  }
}

/** Departments (ADM-07, small form) and the company's task settings. */
@Controller('departments')
@UseGuards(AuthGuard)
export class DepartmentsController {
  constructor(private departments: DepartmentsService) {}

  @Get()
  list(@NestRequest() req: any) {
    return this.departments.list(ctx(req));
  }
  @Post()
  create(@NestRequest() req: any, @Body() body: any) {
    return this.departments.save(ctx(req), null, body);
  }
  @Post('import')
  importRows(@NestRequest() req: any, @Body() body: any) {
    return this.departments.importRows(ctx(req), body);
  }
  @Put(':id')
  update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.departments.save(ctx(req), id, body);
  }
  @Delete(':id')
  remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.departments.remove(ctx(req), id);
  }
}
@Controller('task-settings')
@UseGuards(AuthGuard)
export class TaskSettingsController {
  constructor(private departments: DepartmentsService) {}

  @Get()
  get(@NestRequest() req: any) {
    return this.departments.settings(ctx(req));
  }
  @Put()
  save(@NestRequest() req: any, @Body() body: any) {
    return this.departments.saveSettings(ctx(req), body);
  }
}

@Controller('projects')
@UseGuards(AuthGuard)
export class ProjectsController {
  constructor(private projects: ProjectsService, private chats: ProjectChatsService, private planning: PlanningService) {}

  @Get()
  async list(@NestRequest() req: any, @Query() q: any) {
    return { projects: await this.projects.listProjects(ctx(req), q) };
  }
  @Post()
  create(@NestRequest() req: any, @Body() body: any) {
    return this.projects.createProject(ctx(req), body);
  }
  @Get('closed')
  closed(@NestRequest() req: any) {
    return this.projects.closed(ctx(req));
  }
  @Put(':id/owner')
  owner(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.projects.setOwner(ctx(req), id, body);
  }
  @Get(':id/chats')
  chatList(@NestRequest() req: any, @Param('id') id: string) {
    return this.chats.list(ctx(req), id);
  }
  @Post(':id/chats')
  newChat(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.chats.create(ctx(req), id, body);
  }
  @Get(':id/chats/movable')
  movable(@NestRequest() req: any, @Param('id') id: string) {
    return this.chats.movable(ctx(req), id);
  }
  @Post(':id/chats/move')
  moveChat(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.chats.move(ctx(req), id, body);
  }
  @Get(':id/picture')
  async picture(@NestRequest() req: any, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return sendFile(res, await this.chats.picture(ctx(req), id), true);
  }
  @Put(':id/picture')
  async setPicture(@Req() req: Request & { tenantId: string; userId: string }, @Param('id') id: string) {
    return this.chats.setPicture(ctx(req), id, await readBody(req, MAX_PICTURE_BYTES));
  }
  @Delete(':id/picture')
  removePicture(@NestRequest() req: any, @Param('id') id: string) {
    return this.chats.removePicture(ctx(req), id);
  }
  @Get(':id')
  get(@NestRequest() req: any, @Param('id') id: string) {
    return this.projects.getProject(ctx(req), id);
  }
  @Put(':id')
  update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.projects.updateProject(ctx(req), id, body);
  }
  @Delete(':id')
  remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.projects.deleteProject(ctx(req), id);
  }
  @Get(':id/board')
  board(@NestRequest() req: any, @Param('id') id: string) {
    return this.projects.getBoard(ctx(req), id);
  }
  @Post(':id/join')
  join(@NestRequest() req: any, @Param('id') id: string) {
    return this.projects.join(ctx(req), id);
  }
  @Post(':id/chat')
  chat(@NestRequest() req: any, @Param('id') id: string) {
    return this.projects.openChat(ctx(req), id);
  }
  @Post(':id/members')
  addMember(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.projects.addMember(ctx(req), id, body);
  }
  @Patch(':id/members/:userId')
  setRole(@NestRequest() req: any, @Param('id') id: string, @Param('userId') userId: string, @Body() body: any) {
    return this.projects.setRole(ctx(req), id, userId, body);
  }
  @Delete(':id/members/:userId')
  removeMember(@NestRequest() req: any, @Param('id') id: string, @Param('userId') userId: string) {
    return this.projects.removeMember(ctx(req), id, userId);
  }
  @Post(':id/stages')
  addStage(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.projects.addStage(ctx(req), id, body);
  }
  @Put(':id/stages/:stageId')
  updateStage(@NestRequest() req: any, @Param('id') id: string, @Param('stageId') stageId: string, @Body() body: any) {
    return this.projects.updateStage(ctx(req), id, stageId, body);
  }
  @Delete(':id/stages/:stageId')
  deleteStage(@NestRequest() req: any, @Param('id') id: string, @Param('stageId') stageId: string) {
    return this.projects.deleteStage(ctx(req), id, stageId);
  }

  // Scrum (TSK-10)
  @Get(':id/scrum')
  scrum(@NestRequest() req: any, @Param('id') id: string) {
    return this.planning.scrum(ctx(req), id);
  }
  @Post(':id/scrum/place')
  place(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.planning.place(ctx(req), id, body);
  }
  @Post(':id/sprints')
  addSprint(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.planning.saveSprint(ctx(req), id, null, body);
  }
  @Put(':id/sprints/:sprintId')
  updateSprint(@NestRequest() req: any, @Param('id') id: string, @Param('sprintId') sprintId: string, @Body() body: any) {
    return this.planning.saveSprint(ctx(req), id, sprintId, body);
  }
  @Post(':id/sprints/:sprintId/start')
  startSprint(@NestRequest() req: any, @Param('id') id: string, @Param('sprintId') sprintId: string) {
    return this.planning.startSprint(ctx(req), id, sprintId);
  }
  @Post(':id/sprints/:sprintId/complete')
  completeSprint(@NestRequest() req: any, @Param('id') id: string, @Param('sprintId') sprintId: string, @Body() body: any) {
    return this.planning.completeSprint(ctx(req), id, sprintId, body);
  }
  @Delete(':id/sprints/:sprintId')
  removeSprint(@NestRequest() req: any, @Param('id') id: string, @Param('sprintId') sprintId: string) {
    return this.planning.removeSprint(ctx(req), id, sprintId);
  }
}
