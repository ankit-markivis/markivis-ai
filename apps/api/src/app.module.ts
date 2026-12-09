import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AdminAiController } from './ai/admin-ai.controller';
import { AdminAiService } from './ai/admin-ai.service';
import { AdminTools } from './ai/admin-tools';
import { ModelGateway, RoutingGateway } from './ai/model-gateway';
import { UsageService } from './usage/usage.service';
import { CreativeController } from './creative/creative.controller';
import { CreativeService } from './creative/creative.service';
import { InsightsController } from './usage/insights.controller';
import { InsightsService } from './usage/insights.service';
import { ModelsController } from './ai/models.controller';
import { ModelsService } from './ai/models.service';
import { AgentsController } from './agents/agents.controller';
import { AgentsService } from './agents/agents.service';
import { AuditService } from './audit/audit.service';
import { AuthController } from './auth/auth.controller';
import { ChatController } from './chat/chat.controller';
import { ChatService } from './chat/chat.service';
import { DocumentSearch } from './documents/document-search';
import { DocumentStorage } from './documents/document-storage';
import { DocumentsController } from './documents/documents.controller';
import { DocumentsService } from './documents/documents.service';
import { AuthGuard } from './auth/auth.guard';
import { AuthService } from './auth/auth.service';
import { SessionService } from './auth/session.service';
import { ENV, loadEnv } from './config/env';
import { GuidelinesController } from './guidelines/guidelines.controller';
import { GuidelinesService } from './guidelines/guidelines.service';
import { HealthController } from './health/health.controller';
import { PrismaService } from './prisma/prisma.service';
import { ProjectAccessService } from './projects/project-access.service';
import { ProjectsController } from './projects/projects.controller';
import { ProjectsService } from './projects/projects.service';
import { UsersController } from './users/users.controller';
import { UsersService } from './users/users.service';

// shortcut: one module while the API is small; split into feature modules when chat/models arrive (Phase 5).
@Module({
  controllers: [AuthController, UsersController, ProjectsController, AgentsController, ModelsController, AdminAiController, GuidelinesController, ChatController, DocumentsController, HealthController, InsightsController, CreativeController],
  providers: [
    { provide: ENV, useFactory: () => loadEnv() },
    PrismaService,
    AuditService,
    SessionService,
    AuthService,
    UsersService,
    ProjectAccessService,
    ProjectsService,
    AgentsService,
    { provide: ModelGateway, useClass: RoutingGateway },
    ModelsService,
    UsageService,
    InsightsService,
    CreativeService,
    AdminTools,
    AdminAiService,
    GuidelinesService,
    ChatService,
    DocumentStorage,
    DocumentSearch,
    DocumentsService,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AppModule {}
