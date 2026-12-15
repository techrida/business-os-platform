// The poster's worker module (P7 unit F06): the queue processor and the one-minute sweep schedule. F07 adds
// GlLoadersModule to the imports. It registers the gl.post queue itself, as the other worker modules do, so the
// scheduler can inject it.
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { GlEngineModule } from './gl-engine.module';
import { GL_POST_QUEUE } from './gl-post.constants';
import { GlPostScheduler, GlPostSweeper } from './gl-post.sweeper';
import { GlLoadersModule } from '../loaders/gl-loaders.module';

@Module({
  imports: [GlEngineModule, BullModule.registerQueue({ name: GL_POST_QUEUE }), GlLoadersModule],
  providers: [GlPostSweeper, GlPostScheduler],
})
export class GlPostWorkerModule {}
