// The poster's queue worker (P7 unit F06): `gl.post.one` posts one event; `gl.post.sweep`, every 60 seconds, posts the
// events of every entity that have no journal in the current generation.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { TenantRunner } from '../../../platform/db/tenant-run';
import { GL_POST_QUEUE } from './gl-post.constants';
import { GlPosterService } from './gl-poster.service';

@Processor(GL_POST_QUEUE)
export class GlPostSweeper extends WorkerHost {
  private readonly log = new Logger(GlPostSweeper.name);

  constructor(
    private readonly tenants: TenantRunner,
    private readonly poster: GlPosterService,
  ) {
    super();
  }

  process(_job: Job): Promise<void> {
    throw new Error('not implemented');
  }

  processOne(_data: unknown): Promise<void> {
    throw new Error('not implemented');
  }

  sweep(): Promise<void> {
    throw new Error('not implemented');
  }
}

/** Registers the one-minute sweep. upsertJobScheduler is idempotent, so restarts never stack schedules. */
@Injectable()
export class GlPostScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(GL_POST_QUEUE) private readonly queue: Queue) {}

  onApplicationBootstrap(): Promise<void> {
    throw new Error('not implemented');
  }
}
