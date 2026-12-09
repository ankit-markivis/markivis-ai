import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import {
  createAgentSchema,
  shareAgentSchema,
  updateAgentSchema,
  type CreateAgentInput,
  type ShareAgentInput,
  type UpdateAgentInput,
} from '@companyai/shared';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser, RequirePermission } from '../auth/decorators';
import { ZodPipe } from '../http/zod.pipe';
import { AgentsService } from './agents.service';

const uuid = new ParseUUIDPipe();

/** Per-agent rights (owner / editor / user / moderator) are decided in AgentsService, not here. */
@Controller('agents')
export class AgentsController {
  constructor(private readonly agents: AgentsService) {}

  @Get()
  list(@CurrentUser() actor: AuthUser) {
    return this.agents.list(actor);
  }

  @Post()
  @RequirePermission('agents.create')
  create(@CurrentUser() actor: AuthUser, @Body(new ZodPipe(createAgentSchema)) body: CreateAgentInput) {
    return this.agents.create(actor, body);
  }

  @Get(':id')
  get(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.agents.get(actor, id);
  }

  @Patch(':id')
  update(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string, @Body(new ZodPipe(updateAgentSchema)) body: UpdateAgentInput) {
    return this.agents.update(actor, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.agents.remove(actor, id);
  }

  @Get(':id/versions')
  versions(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.agents.versions(actor, id);
  }

  @Post(':id/versions/:version/restore')
  restore(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string, @Param('version', ParseIntPipe) version: number) {
    return this.agents.restore(actor, id, version);
  }

  @Post(':id/shares')
  share(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string, @Body(new ZodPipe(shareAgentSchema)) body: ShareAgentInput) {
    return this.agents.share(actor, id, body);
  }

  @Delete(':id/shares/:shareId')
  unshare(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string, @Param('shareId', uuid) shareId: string) {
    return this.agents.unshare(actor, id, shareId);
  }
}
