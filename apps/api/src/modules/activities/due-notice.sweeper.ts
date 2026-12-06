// The follow-up due job (worker only, C31): every 15 minutes it gives each assignee of a follow-up due today in
// Asia/Kathmandu one bell notice. Stub until the job is written.
import { Injectable } from '@nestjs/common';

import { type TenantSweepResult, TenantRunner } from '../../platform/db/tenant-run';
import { NotifyService } from '../../platform/notify/notify.service';

export interface FollowUpDueResult {
  notified: number;
  failed: number;
  tenants: TenantSweepResult;
}

@Injectable()
export class FollowUpDueSweeper {
  constructor(
    readonly tenants: TenantRunner,
    readonly notify: NotifyService,
  ) {}

  sweep(_now: Date = new Date()): Promise<FollowUpDueResult> {
    throw new Error('not implemented');
  }
}
