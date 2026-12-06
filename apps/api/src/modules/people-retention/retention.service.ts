// The retention runner (P7 unit H05): once a day per entity, one retention_runs row per data class. An empty period
// writes 'not_set' ("Retention not set") and purges nothing; a set period runs the class's registered handlers with
// the cut-off date. One ops.people_job_runs row per entity and day makes the day run once.
import type {
  ListRetentionRunsQuery,
  RetentionDataClass,
  RetentionRunDto,
  RetentionStatusDto,
} from '@bos/contracts';
import { Injectable } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import type { DbTransaction, TxScope } from '../../platform/db/tx';
import type { RetentionHandler } from './retention.ports';

export type RetentionState =
  | { dataClass: RetentionDataClass; set: false }
  | { dataClass: RetentionDataClass; set: true; months: number };

@Injectable()
export class RetentionService {
  constructor(private readonly audit: AuditService) {}

  registerHandler(handler: RetentionHandler): void {
    void handler;
    throw new Error('not implemented');
  }

  handlersFor(dataClass: RetentionDataClass): readonly RetentionHandler[] {
    void dataClass;
    throw new Error('not implemented');
  }

  stateOf(
    tx: DbTransaction,
    scope: TxScope,
    dataClass: RetentionDataClass,
  ): Promise<RetentionState> {
    void [tx, scope, dataClass, this.audit];
    throw new Error('not implemented');
  }

  isSet(tx: DbTransaction, scope: TxScope, dataClass: RetentionDataClass): Promise<boolean> {
    void [tx, scope, dataClass];
    throw new Error('not implemented');
  }

  runFor(tx: DbTransaction, scope: TxScope, runDate: string): Promise<void> {
    void [tx, scope, runDate];
    throw new Error('not implemented');
  }

  status(tx: DbTransaction, scope: TxScope): Promise<RetentionStatusDto> {
    void [tx, scope];
    throw new Error('not implemented');
  }

  listRuns(
    tx: DbTransaction,
    scope: TxScope,
    query: ListRetentionRunsQuery,
  ): Promise<{ items: RetentionRunDto[]; total: number }> {
    void [tx, scope, query];
    throw new Error('not implemented');
  }
}
