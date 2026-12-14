// Finance module of modules/gl/books (P7 unit F08).
import { BullModule } from '@nestjs/bullmq';
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { AuthModule } from '../../../platform/auth/auth.module';
import { STEP_UP_MAX_AGE_SECONDS, stepUpMaxAgeFromEnv } from '../../../platform/auth/step-up';
import { DocumentsModule } from '../../../platform/documents/documents.module';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { NotifyModule } from '../../../platform/notify/notify.module';
import { SettingsModule } from '../../../platform/settings/settings.module';
import { GlEngineModule } from '../engine/gl-engine.module';
import { GlPeriodsModule } from '../periods/gl-periods.module';
import { BooksCloseChecks } from './books-close-checks';
import { BooksTieOuts } from './books-tie-outs';
import { AdviserSignoffsService } from './adviser-signoffs.service';
import { AdviserSignoffDocumentOwnerPolicy } from './adviser-signoff-owner.policy';
import { GlBooksCaller } from './gl-books.caller';
import { GlBooksController } from './gl-books.controller';
import { GlBooksService } from './gl-books.service';
import { GlExceptionsService } from './gl-exceptions.service';
import { GL_REBUILD_QUEUE } from './gl-rebuild.constants';
import { GlRebuildService } from './gl-rebuild.service';
import { GlTieOutService } from './gl-tie-out.service';

@Module({
  imports: [
    AuditModule,
    AuthModule,
    DocumentsModule,
    NotifyModule,
    SettingsModule,
    GlEngineModule,
    GlPeriodsModule,
    BullModule.registerQueue({ name: GL_REBUILD_QUEUE }),
  ],
  controllers: [GlBooksController],
  providers: [
    GlBooksCaller,
    GlBooksService,
    GlRebuildService,
    GlTieOutService,
    GlExceptionsService,
    AdviserSignoffsService,
    BooksTieOuts,
    BooksCloseChecks,
    {
      provide: STEP_UP_MAX_AGE_SECONDS,
      useFactory: () => stepUpMaxAgeFromEnv(process.env.STEP_UP_MAX_AGE_SECONDS),
    },
  ],
  exports: [GlTieOutService],
})
export class GlBooksModule implements OnModuleInit {
  constructor(private readonly documents: DocumentsService) {}

  onModuleInit(): void {
    this.documents.registerOwner(new AdviserSignoffDocumentOwnerPolicy());
  }
}
