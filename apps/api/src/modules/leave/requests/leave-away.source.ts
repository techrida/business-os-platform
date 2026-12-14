import { Injectable } from '@nestjs/common';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { MyTeamAwaySource } from '../../me/work-summary.ports';
import { LeaveRequestsReadService } from './leave-requests-read.service';

@Injectable()
export class LeaveAwaySource implements MyTeamAwaySource {
  readonly key = 'leave';
  constructor(private readonly read: LeaveRequestsReadService) {}
  async awayOn(
    tx: DbTransaction,
    scope: TxScope,
    employeeIds: readonly string[],
    day: string,
  ): Promise<{ employeeId: string; label: string }[]> {
    if (!employeeIds.length) return [];
    return (await this.read.onLeaveOn(tx, scope, day, employeeIds)).map((employeeId) => ({
      employeeId,
      label: 'On leave',
    }));
  }
}
