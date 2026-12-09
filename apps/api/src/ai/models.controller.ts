import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { createModelSchema, updateModelSchema, type CreateModelInput, type UpdateModelInput } from '@companyai/shared';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser, RequirePermission } from '../auth/decorators';
import { ZodPipe } from '../http/zod.pipe';
import { ModelsService } from './models.service';

const uuid = new ParseUUIDPipe();

@Controller('models')
@RequirePermission('models.manage')
export class ModelsController {
  constructor(private readonly models: ModelsService) {}

  @Get()
  list(@CurrentUser() actor: AuthUser) {
    return this.models.list(actor);
  }

  /** Which providers the server has credentials for (never the credentials). */
  @Get('providers')
  providers() {
    return this.models.providers();
  }

  @Post()
  create(@CurrentUser() actor: AuthUser, @Body(new ZodPipe(createModelSchema)) body: CreateModelInput) {
    return this.models.create(actor, body);
  }

  @Patch(':id')
  update(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string, @Body(new ZodPipe(updateModelSchema)) body: UpdateModelInput) {
    return this.models.update(actor, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.models.remove(actor, id);
  }

  @Post(':id/test')
  @HttpCode(200)
  test(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.models.test(actor, id);
  }
}
