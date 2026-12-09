import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { createUserSchema, updateUserSchema, type CreateUserInput, type UpdateUserInput } from '@companyai/shared';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser, RequirePermission } from '../auth/decorators';
import { ZodPipe } from '../http/zod.pipe';
import { UsersService } from './users.service';

@Controller()
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('users')
  @RequirePermission('users.read')
  list(@CurrentUser() actor: AuthUser) {
    return this.users.list(actor);
  }

  @Get('users/directory')
  @RequirePermission('agents.create')
  directory(@CurrentUser() actor: AuthUser) {
    return this.users.directory(actor);
  }

  @Post('users')
  @RequirePermission('users.manage')
  create(@CurrentUser() actor: AuthUser, @Body(new ZodPipe(createUserSchema)) body: CreateUserInput) {
    return this.users.create(actor, body);
  }

  @Patch('users/:id')
  @RequirePermission('users.manage')
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(updateUserSchema)) body: UpdateUserInput,
  ) {
    return this.users.update(actor, id, body);
  }

  /** Any signed-in user: needed for department selectors across the app. */
  @Get('departments')
  departments(@CurrentUser() actor: AuthUser) {
    return this.users.departments(actor);
  }
}
