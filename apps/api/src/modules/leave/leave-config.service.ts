// Leave types and their dated rules (P7 unit H11; plan names/people/api.md section 9). A type ships as a draft with no
// rule; HR adds rules (each new rule ends the open earlier one the day before it starts), confirms them and activates
// the type. Rules are never edited otherwise.
import {
  type CreateLeavePolicyBody,
  type CreateLeaveTypeBody,
  type LeavePolicyDto,
  type LeaveTypeDto,
  type PeopleVersionBodySchema,
  type UpdateLeaveTypeBody,
} from '@bos/contracts';
import { leaveTypePolicies, leaveTypes } from '@bos/db';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { z } from 'zod';

import { DB, type Db } from '../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../platform/db/tx';
import { LeaveCaller } from './leave.caller';

/** Injection token for a test clock; production uses the system time. Every leave service reads it. */
export const LEAVE_CLOCK = Symbol('LEAVE_CLOCK');

/** `{ expectedVersion }`: the body of confirm, activate, retire and close. */
export type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;
export type TypeRow = typeof leaveTypes.$inferSelect;
export type PolicyRow = typeof leaveTypePolicies.$inferSelect;

export function toPolicyDto(_row: PolicyRow): LeavePolicyDto {
  throw new Error('not implemented');
}

export function toTypeDto(_row: TypeRow, _policies: PolicyRow[], _today: string): LeaveTypeDto {
  throw new Error('not implemented');
}

@Injectable()
export class LeaveConfigService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: LeaveCaller,
    @Optional()
    @Inject(LEAVE_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  // For the daily step and other units. The caller opens the transaction.

  ensureDefaultLeaveTypes(_tx: DbTransaction, _scope: TxScope): Promise<void> {
    throw new Error('not implemented');
  }

  policyInForce(
    _tx: DbTransaction,
    _scope: TxScope,
    _leaveTypeId: string,
    _day: string,
  ): Promise<PolicyRow | null> {
    throw new Error('not implemented');
  }

  // Routes.

  listTypes(): Promise<LeaveTypeDto[]> {
    throw new Error('not implemented');
  }

  getType(_id: string): Promise<LeaveTypeDto> {
    throw new Error('not implemented');
  }

  createType(_body: CreateLeaveTypeBody): Promise<LeaveTypeDto> {
    throw new Error('not implemented');
  }

  updateType(_id: string, _body: UpdateLeaveTypeBody): Promise<LeaveTypeDto> {
    throw new Error('not implemented');
  }

  addPolicy(_id: string, _body: CreateLeavePolicyBody): Promise<LeaveTypeDto> {
    throw new Error('not implemented');
  }

  confirmPolicy(_id: string, _policyId: string, _body: PeopleVersionBody): Promise<LeaveTypeDto> {
    throw new Error('not implemented');
  }

  activate(_id: string, _body: PeopleVersionBody): Promise<LeaveTypeDto> {
    throw new Error('not implemented');
  }

  retire(_id: string, _body: PeopleVersionBody): Promise<LeaveTypeDto> {
    throw new Error('not implemented');
  }
}
