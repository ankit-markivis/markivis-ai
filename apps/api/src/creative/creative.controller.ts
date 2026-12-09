import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  assetQuerySchema,
  editImageSchema,
  generateImageSchema,
  MAX_IMAGE_BYTES,
  reviewAssetSchema,
  updateAssetSchema,
  type AssetQuery,
  type EditImageInput,
  type GenerateImageInput,
  type UpdateAssetInput,
} from '@companyai/shared';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser, RequirePermission } from '../auth/decorators';
import { ZodPipe } from '../http/zod.pipe';
import { CreativeService } from './creative.service';

const uuid = new ParseUUIDPipe();
const jobsQuery = z.object({ projectId: z.uuid().optional() });
const fileQuery = z.object({ download: z.enum(['1']).optional() });

/** Creative Studio. Everything needs creative.use; assets and jobs are project-scoped through ProjectAccessService. */
@Controller()
@RequirePermission('creative.use')
export class CreativeController {
  constructor(private readonly creative: CreativeService) {}

  @Get('creative/models')
  models(@CurrentUser() actor: AuthUser, @Query('projectId', new ParseUUIDPipe({ optional: true })) projectId?: string) {
    return this.creative.models(actor, projectId);
  }

  /** Starts a generation; poll GET creative/jobs/:id for progress. */
  @Post('creative/jobs')
  @HttpCode(202)
  generate(@CurrentUser() actor: AuthUser, @Body(new ZodPipe(generateImageSchema)) body: GenerateImageInput) {
    return this.creative.generate(actor, body);
  }

  @Get('creative/jobs')
  jobs(@CurrentUser() actor: AuthUser, @Query(new ZodPipe(jobsQuery)) q: { projectId?: string }) {
    return this.creative.jobs(actor, q.projectId);
  }

  @Get('creative/jobs/:id')
  job(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.creative.job(actor, id);
  }

  @Post('creative/jobs/:id/cancel')
  @HttpCode(200)
  cancel(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.creative.cancel(actor, id);
  }

  @Get('creative/assets')
  list(@CurrentUser() actor: AuthUser, @Query(new ZodPipe(assetQuerySchema)) q: AssetQuery) {
    return this.creative.list(actor, q);
  }

  /** multipart/form-data with one `file` field (PNG, JPEG or WebP, checked by content). */
  @Post('projects/:projectId/creative/assets')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 0, parts: 2 } }))
  upload(@CurrentUser() actor: AuthUser, @Param('projectId', uuid) projectId: string, @UploadedFile() file: { buffer: Buffer; originalname: string; size: number } | undefined) {
    return this.creative.upload(actor, projectId, file);
  }

  @Get('creative/assets/:id')
  detail(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.creative.detail(actor, id);
  }

  /** The image itself: inline for previews, or ?download=1 for a download. Type comes from the sniffed bytes. */
  @Get('creative/assets/:id/file')
  async file(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string, @Query(new ZodPipe(fileQuery)) q: { download?: '1' }) {
    const f = await this.creative.file(actor, id);
    return new StreamableFile(f.stream, { type: f.mimeType, disposition: `${q.download ? 'attachment' : 'inline'}; filename="${f.filename}"` });
  }

  @Post('creative/assets/:id/edits')
  @HttpCode(202)
  edit(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string, @Body(new ZodPipe(editImageSchema)) body: EditImageInput) {
    return this.creative.edit(actor, id, body);
  }

  @Post('creative/assets/:id/review')
  @HttpCode(200)
  review(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string, @Body(new ZodPipe(reviewAssetSchema)) body: { modelId: string | null }) {
    return this.creative.review(actor, id, body.modelId);
  }

  @Patch('creative/assets/:id')
  update(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string, @Body(new ZodPipe(updateAssetSchema)) body: UpdateAssetInput) {
    return this.creative.update(actor, id, body);
  }

  @Delete('creative/assets/:id')
  @HttpCode(204)
  remove(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.creative.remove(actor, id);
  }
}
