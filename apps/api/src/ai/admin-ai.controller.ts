import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { adminMessageSchema } from '@companyai/shared';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser, RequirePermission } from '../auth/decorators';
import { ZodPipe } from '../http/zod.pipe';
import { AdminAiService } from './admin-ai.service';

const uuid = new ParseUUIDPipe();
const message = new ZodPipe(adminMessageSchema);

/** Super Admin AI. Conversations and actions are private to the admin who created them. */
@Controller('admin-ai')
@RequirePermission('admin_ai.use')
export class AdminAiController {
  constructor(private readonly ai: AdminAiService) {}

  @Get('status')
  status(@CurrentUser() actor: AuthUser) {
    return this.ai.status(actor);
  }

  @Get('conversations')
  conversations(@CurrentUser() actor: AuthUser) {
    return this.ai.conversations(actor);
  }

  @Post('conversations')
  start(@CurrentUser() actor: AuthUser, @Body(message) body: { content: string }) {
    return this.ai.send(actor, null, body.content);
  }

  @Get('conversations/:id')
  conversation(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.ai.conversation(actor, id);
  }

  @Post('conversations/:id/messages')
  send(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string, @Body(message) body: { content: string }) {
    return this.ai.send(actor, id, body.content);
  }

  @Post('actions/:id/confirm')
  @HttpCode(200)
  confirm(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.ai.confirm(actor, id);
  }

  @Post('actions/:id/reject')
  @HttpCode(200)
  reject(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.ai.reject(actor, id);
  }
}
