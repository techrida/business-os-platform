// LeadIntakeService (C31, US-118): a lead from the public website form, created inside the caller's transaction.
// Stub until the method is written.
import { type LeadIngestBody } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import type { DbTransaction } from '../../platform/db/db.module';
import type { Actor, TxScope } from '../../platform/db/tx';
import { NotifyService } from '../../platform/notify/notify.service';
import { NumberingService } from '../../platform/settings/numbering.service';

@Injectable()
export class LeadIntakeService {
  constructor(
    readonly audit: AuditService,
    readonly numbering: NumberingService,
    readonly notify: NotifyService,
  ) {}

  intake(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _input: LeadIngestBody,
  ): Promise<{ leadId: string; created: boolean }> {
    throw new Error('not implemented');
  }
}
