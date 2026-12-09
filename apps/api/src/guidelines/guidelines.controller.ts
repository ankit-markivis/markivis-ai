import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { createGuidelineSchema, saveDraftSchema, type CreateGuidelineInput, type SaveDraftInput } from '@companyai/shared';
import { z } from 'zod';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators';
import { ZodPipe } from '../http/zod.pipe';
import { GuidelinesService } from './guidelines.service';

const uuid = new ParseUUIDPipe();
const departmentList = z.array(z.uuid()).max(20);

/** Read rights follow scope (company/department: everyone; project: project access). Edit/publish rights are decided in the service. */
@Controller('guidelines')
export class GuidelinesController {
  constructor(private readonly guidelines: GuidelinesService) {}

  @Get()
  list(@CurrentUser() actor: AuthUser) {
    return this.guidelines.list(actor);
  }

  /** Preview of what the AI will receive. `departmentIds` is a comma-separated list. */
  @Get('resolve')
  resolve(@CurrentUser() actor: AuthUser, @Query('projectId') projectId?: string, @Query('departmentIds') departmentIds?: string) {
    if (projectId) uuid.transform(projectId, { type: 'query' });
    const depts = departmentList.safeParse(departmentIds ? departmentIds.split(',') : []);
    if (!depts.success) throw new BadRequestException('departmentIds must be up to 20 comma-separated ids');
    return this.guidelines.resolve(actor, projectId ?? null, depts.data);
  }

  @Post()
  create(@CurrentUser() actor: AuthUser, @Body(new ZodPipe(createGuidelineSchema)) body: CreateGuidelineInput) {
    return this.guidelines.create(actor, body);
  }

  @Get(':id')
  get(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.guidelines.get(actor, id);
  }

  @Get(':id/versions/:version')
  version(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string, @Param('version', ParseIntPipe) version: number) {
    return this.guidelines.version(actor, id, version);
  }

  @Get(':id/diff')
  diff(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string, @Query('from', ParseIntPipe) from: number, @Query('to', ParseIntPipe) to: number) {
    return this.guidelines.diff(actor, id, from, to);
  }

  @Put(':id/draft')
  saveDraft(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string, @Body(new ZodPipe(saveDraftSchema)) body: SaveDraftInput) {
    return this.guidelines.saveDraft(actor, id, body);
  }

  @Delete(':id/draft')
  @HttpCode(204)
  discard(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.guidelines.discardDraft(actor, id);
  }

  @Get(':id/draft/check')
  check(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.guidelines.check(actor, id);
  }

  @Post(':id/draft/publish')
  @HttpCode(200)
  publish(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.guidelines.publish(actor, id);
  }
}
