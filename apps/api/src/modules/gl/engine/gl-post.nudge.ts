// Asks the worker to post one event now instead of on the next sweep (P7 unit F06). Called after a commit, and only
// by F08 and F09: money commands do not nudge (names/finance/keys.md ruling 3); the 60-second sweep finds every event.
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { z } from 'zod';

import type { TxScope } from '../../../platform/db/tx';
import { nudgeWithin } from '../../../platform/queue/nudge-timeout';
import { GL_POST_ONE_JOB, GL_POST_QUEUE } from './gl-post.constants';

export const GlPostJobSchema = z.strictObject({
  tenantId: z.guid(),
  organizationId: z.guid(),
  postingEventId: z.guid(),
});

@Injectable()
export class GlPostNudge {
  private readonly log = new Logger(GlPostNudge.name);

  constructor(@InjectQueue(GL_POST_QUEUE) private readonly queue: Queue) {}

  /** Never throws. */
  async nudge(scope: TxScope, postingEventId: string): Promise<void> {
    await nudgeWithin(
      this.log,
      `gl post nudge: ${postingEventId}`,
      () =>
        this.queue.add(
          GL_POST_ONE_JOB,
          { tenantId: scope.tenantId, organizationId: scope.organizationId, postingEventId },
          {
            jobId: `${GL_POST_ONE_JOB}-${postingEventId}`,
            removeOnComplete: true,
            removeOnFail: true,
          },
        ),
      (error) =>
        this.log.warn(
          `gl post nudge failed, the sweep will post it: ${postingEventId} ${error instanceof Error ? error.message : String(error)}`,
        ),
    );
  }
}
