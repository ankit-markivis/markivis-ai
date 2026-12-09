import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import {
  chatMessageSchema,
  conversationSearchSchema,
  createConversationSchema,
  messageFeedbackSchema,
  proposalDecisionSchema,
  updateConversationSchema,
  type ChatStreamEvent,
  type CreateConversationInput,
  type UpdateConversationInput,
} from '@companyai/shared';
import type { Response } from 'express';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser, RequirePermission } from '../auth/decorators';
import { ZodPipe } from '../http/zod.pipe';
import { ChatService } from './chat.service';

const uuid = new ParseUUIDPipe();

/** Team chat. Conversations are private to their owner; project chats also need live project access. */
@Controller('chat')
@RequirePermission('chat.use')
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  @Get('models')
  models(@CurrentUser() actor: AuthUser, @Query('projectId', new ParseUUIDPipe({ optional: true })) projectId?: string) {
    return this.chat.modelOptions(actor, projectId);
  }

  @Get('conversations')
  list(@CurrentUser() actor: AuthUser, @Query(new ZodPipe(conversationSearchSchema)) query: { q?: string }) {
    return this.chat.list(actor, query.q || undefined);
  }

  @Post('conversations')
  create(@CurrentUser() actor: AuthUser, @Body(new ZodPipe(createConversationSchema)) body: CreateConversationInput) {
    return this.chat.create(actor, body);
  }

  @Get('conversations/:id')
  get(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.chat.get(actor, id);
  }

  @Patch('conversations/:id')
  update(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string, @Body(new ZodPipe(updateConversationSchema)) body: UpdateConversationInput) {
    return this.chat.update(actor, id, body);
  }

  @Delete('conversations/:id')
  @HttpCode(204)
  remove(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.chat.remove(actor, id);
  }

  @Post('conversations/:id/context/refresh')
  @HttpCode(200)
  refresh(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.chat.refreshContext(actor, id);
  }

  @Post('conversations/:id/stop')
  @HttpCode(200)
  stop(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.chat.stop(actor, id);
  }

  @Post('conversations/:id/messages/:messageId/proposal')
  @HttpCode(200)
  decide(
    @CurrentUser() actor: AuthUser,
    @Param('id', uuid) id: string,
    @Param('messageId', uuid) messageId: string,
    @Body(new ZodPipe(proposalDecisionSchema)) body: { decision: 'approve' | 'reject' },
  ) {
    return this.chat.decideProposal(actor, id, messageId, body.decision);
  }

  @Put('conversations/:id/messages/:messageId/feedback')
  feedback(
    @CurrentUser() actor: AuthUser,
    @Param('id', uuid) id: string,
    @Param('messageId', uuid) messageId: string,
    @Body(new ZodPipe(messageFeedbackSchema)) body: { rating: 'up' | 'down' | null },
  ) {
    return this.chat.feedback(actor, id, messageId, body.rating);
  }

  /** Server-Sent Events: `data: <ChatStreamEvent JSON>` per event. Errors before the stream starts are normal JSON responses. */
  @Post('conversations/:id/messages')
  async send(
    @CurrentUser() actor: AuthUser,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(chatMessageSchema)) body: { content: string },
    @Res() res: Response,
  ) {
    await this.chat.send(actor, id, body.content, {
      start: () => {
        res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' });
        res.flushHeaders();
      },
      send: (e: ChatStreamEvent) => res.write(`data: ${JSON.stringify(e)}\n\n`),
      end: () => res.end(),
      // `close` on the response fires when the client goes away before we finish.
      onClose: (fn) => res.on('close', fn),
    });
  }
}
