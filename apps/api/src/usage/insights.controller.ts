import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import {
  auditQuerySchema,
  createLimitSchema,
  createPriceSchema,
  usageQuerySchema,
  type AuditQuery,
  type CreateLimitInput,
  type CreatePriceInput,
  type UsageQuery,
} from '@companyai/shared';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, RequirePermission } from '../auth/decorators';
import { ZodPipe } from '../http/zod.pipe';
import { InsightsService } from './insights.service';

const uuid = new ParseUUIDPipe();

/** Pricing, quotas, usage analytics, the audit log and system health. */
@Controller()
export class InsightsController {
  constructor(private readonly insights: InsightsService) {}

  @Get('models/:id/prices')
  @RequirePermission('models.manage')
  prices(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.insights.prices(actor, id);
  }

  @Post('models/:id/prices')
  @RequirePermission('models.manage')
  addPrice(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string, @Body(new ZodPipe(createPriceSchema)) body: CreatePriceInput) {
    return this.insights.addPrice(actor, id, body);
  }

  @Get('admin/limits')
  @RequirePermission('models.manage')
  limits(@CurrentUser() actor: AuthUser) {
    return this.insights.limits(actor);
  }

  @Post('admin/limits')
  @RequirePermission('models.manage')
  addLimit(@CurrentUser() actor: AuthUser, @Body(new ZodPipe(createLimitSchema)) body: CreateLimitInput) {
    return this.insights.addLimit(actor, body);
  }

  @Delete('admin/limits/:id')
  @HttpCode(204)
  @RequirePermission('models.manage')
  removeLimit(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.insights.removeLimit(actor, id);
  }

  @Get('analytics/usage')
  @RequirePermission('analytics.read')
  usage(@CurrentUser() actor: AuthUser, @Query(new ZodPipe(usageQuerySchema)) q: UsageQuery) {
    return this.insights.report(actor, q);
  }

  @Get('admin/system')
  @RequirePermission('analytics.read')
  system(@CurrentUser() actor: AuthUser) {
    return this.insights.system(actor);
  }

  @Get('admin/audit')
  @RequirePermission('audit.read')
  auditLog(@CurrentUser() actor: AuthUser, @Query(new ZodPipe(auditQuerySchema)) q: AuditQuery) {
    return this.insights.auditLog(actor, q);
  }
}
