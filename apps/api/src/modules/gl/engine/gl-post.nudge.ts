// Asks the worker to post one event now instead of on the next sweep (P7 unit F06). Called after a commit, and only
// by F08 and F09: money commands do not nudge (names/finance/keys.md ruling 3); the 60-second sweep finds every event.
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { z } from 'zod';

import type { TxScope } from '../../../platform/db/tx';
import { GL_POST_QUEUE } from './gl-post.constants';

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
  nudge(_scope: TxScope, _postingEventId: string): Promise<void> {
    throw new Error('not implemented');
  }
}
