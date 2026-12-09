import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import {
  createProjectSchema,
  setMemberSchema,
  updateProjectSchema,
  type CreateProjectInput,
  type UpdateProjectInput,
} from '@companyai/shared';
import type { z } from 'zod';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser, RequirePermission } from '../auth/decorators';
import { ZodPipe } from '../http/zod.pipe';
import { ProjectsService } from './projects.service';

const uuid = new ParseUUIDPipe();

/** Read/edit rights per project are decided by ProjectAccessService inside the service, not here. */
@Controller('projects')
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Get()
  list(@CurrentUser() actor: AuthUser) {
    return this.projects.list(actor);
  }

  @Post()
  @RequirePermission('projects.manage')
  create(@CurrentUser() actor: AuthUser, @Body(new ZodPipe(createProjectSchema)) body: CreateProjectInput) {
    return this.projects.create(actor, body);
  }

  /** Models a project manager may approve for a project. Declared before ':id'. */
  @Get('model-registry')
  @RequirePermission('projects.manage')
  modelRegistry(@CurrentUser() actor: AuthUser) {
    return this.projects.modelRegistry(actor);
  }

  @Get(':id')
  get(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.projects.get(actor, id);
  }

  @Patch(':id')
  update(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string, @Body(new ZodPipe(updateProjectSchema)) body: UpdateProjectInput) {
    return this.projects.update(actor, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.projects.remove(actor, id);
  }

  @Put(':id/members/:userId')
  setMember(
    @CurrentUser() actor: AuthUser,
    @Param('id', uuid) id: string,
    @Param('userId', uuid) userId: string,
    @Body(new ZodPipe(setMemberSchema)) body: z.infer<typeof setMemberSchema>,
  ) {
    return this.projects.setMember(actor, id, userId, body.role);
  }

  @Delete(':id/members/:userId')
  @HttpCode(204)
  removeMember(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string, @Param('userId', uuid) userId: string) {
    return this.projects.removeMember(actor, id, userId);
  }
}
