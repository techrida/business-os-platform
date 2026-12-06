// The poster's worker module (P7 unit F06): the queue processor and the one-minute sweep schedule. F07 adds
// GlLoadersModule to the imports.
import { Module } from '@nestjs/common';

import { GlEngineModule } from './gl-engine.module';
import { GlPostScheduler, GlPostSweeper } from './gl-post.sweeper';

@Module({ imports: [GlEngineModule], providers: [GlPostSweeper, GlPostScheduler] })
export class GlPostWorkerModule {}
