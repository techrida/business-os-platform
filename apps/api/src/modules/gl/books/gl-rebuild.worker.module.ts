// Finance worker module of modules/gl/books (P7 unit F08).
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { NotifyModule } from '../../../platform/notify/notify.module';
import { GlEngineModule } from '../engine/gl-engine.module';
import { GlLoadersModule } from '../loaders/gl-loaders.module';
import { BooksTieOuts } from './books-tie-outs';
import { GL_REBUILD_QUEUE } from './gl-rebuild.constants';
import { GlRebuildProcessor, GlRebuildScheduler } from './gl-rebuild.processor';
import { GlRebuildService } from './gl-rebuild.service';
import { GlTieOutService } from './gl-tie-out.service';
import { PayrollTieOutModule } from '../../payroll/outputs/payroll-tie-out.module';

@Module({
  imports: [
    AuditModule,
    NotifyModule,
    GlEngineModule,
    GlLoadersModule,
    PayrollTieOutModule,
    BullModule.registerQueue({ name: GL_REBUILD_QUEUE }),
  ],
  providers: [
    GlRebuildService,
    GlTieOutService,
    BooksTieOuts,
    GlRebuildProcessor,
    GlRebuildScheduler,
  ],
})
export class GlRebuildWorkerModule {}
