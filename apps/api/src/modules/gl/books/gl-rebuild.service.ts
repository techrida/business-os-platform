import type { PostingRunRow } from './gl-books.rules';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';

import { AuditService } from '../../../platform/audit/audit.service';
import { TenantRunner } from '../../../platform/db/db.module';
import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { GlPosterService } from '../engine/gl-poster.service';
import { GL_REBUILD_QUEUE } from './gl-rebuild.constants';
import { GlTieOutService } from './gl-tie-out.service';

@Injectable()
export class GlRebuildService {
  private readonly log = new Logger(GlRebuildService.name);

  constructor(
    private readonly tenants: TenantRunner,
    private readonly poster: GlPosterService,
    private readonly tieOuts: GlTieOutService,
    private readonly notify: NotifyService,
    private readonly audit: AuditService,
    @InjectQueue(GL_REBUILD_QUEUE) private readonly queue: Queue,
  ) {}

  startRun(
    tx: DbTransaction,
    scope: TxScope,
    kind: 'rebuild' | 'go_live',
    generation: number,
    startedBy: string,
  ): Promise<PostingRunRow> {
    throw new Error('not implemented');
  }

  enqueue(scope: TxScope, postingRunId: string): Promise<void> {
    throw new Error('not implemented');
  }

  run(scope: TxScope, postingRunId: string): Promise<void> {
    throw new Error('not implemented');
  }

  catchUp(scope: TxScope, postingRunId: string): Promise<void> {
    throw new Error('not implemented');
  }

  switchOver(scope: TxScope, postingRunId: string): Promise<void> {
    throw new Error('not implemented');
  }

  goLive(scope: TxScope, postingRunId: string): Promise<void> {
    throw new Error('not implemented');
  }

  markFailed(scope: TxScope, postingRunId: string, error: string): Promise<void> {
    throw new Error('not implemented');
  }

  private carryIgnored(
    tx: DbTransaction,
    scope: TxScope,
    from: number,
    to: number,
  ): Promise<number> {
    throw new Error('not implemented');
  }
}
