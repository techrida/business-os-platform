import type {
  AdvanceOutstandingDto,
  AdvanceOutstandingQuery,
  AdvanceReasonBody,
  AdvanceWriteOffBody,
  CreateTravelAdvanceBody,
  ListTravelAdvancesQuery,
  TravelAdvanceDto,
  UpdateTravelAdvanceBody,
} from '@bos/contracts';
import { travelAdvances } from '@bos/db';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { SettingsService } from '../../../platform/settings/settings.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { EmployeesService } from '../../employees/employees.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { LedgerService } from '../../ledger/ledger.service';
import type { ClaimRow, PeopleVersionBody } from '../expense-claims.service';
import { ExpensesCaller } from '../expenses.caller';
import { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { EXPENSES_CLOCK } from '../expenses.tokens';
import type { PayoutHandoff } from '../handoffs/expense-payout.port';

export interface AdvanceBalance {
  advanceId: string;
  number: string;
  employeeId: string;
  outstandingNpr: string;
  settlementDueDate: string | null;
}

export type AdvanceRow = typeof travelAdvances.$inferSelect;
export interface AdvanceHead {
  row: AdvanceRow;
  employeeUserId: string | null;
}

/** API service for staff routes; the worker imports only the transaction-safe ledger readers. */
@Injectable()
export class AdvancesService {
  constructor(
    @Inject(DB) _db: Db,
    _caller: ExpensesCaller,
    _employees: EmployeesService,
    _reporting: ReportingLineService,
    _settings: SettingsService,
    _money: MoneyService,
    _numbering: NumberingService,
    _approvals: ApprovalsService,
    _audit: AuditService,
    _ledger: LedgerService,
    @Optional() @Inject(EXPENSES_CLOCK) _clock: () => Date = () => new Date(),
  ) {}

  create(_body: CreateTravelAdvanceBody): Promise<TravelAdvanceDto> {
    throw new Error('not implemented');
  }
  update(_id: string, _body: UpdateTravelAdvanceBody): Promise<TravelAdvanceDto> {
    throw new Error('not implemented');
  }
  submit(_id: string, _body: PeopleVersionBody, _idempotencyKey: string): Promise<TravelAdvanceDto> {
    throw new Error('not implemented');
  }
  cancel(_id: string, _body: PeopleVersionBody): Promise<TravelAdvanceDto> {
    throw new Error('not implemented');
  }
  requestRefund(_id: string, _body: PeopleVersionBody): Promise<TravelAdvanceDto> {
    throw new Error('not implemented');
  }
  sendToRecovery(_id: string, _body: AdvanceReasonBody): Promise<TravelAdvanceDto> {
    throw new Error('not implemented');
  }
  writeOff(
    _id: string,
    _body: AdvanceWriteOffBody,
    _idempotencyKey: string,
  ): Promise<TravelAdvanceDto> {
    throw new Error('not implemented');
  }
  list(_query: ListTravelAdvancesQuery): Promise<{ items: TravelAdvanceDto[]; total: number }> {
    throw new Error('not implemented');
  }
  get(_id: string): Promise<TravelAdvanceDto> {
    throw new Error('not implemented');
  }
  outstandingReport(_query: AdvanceOutstandingQuery): Promise<AdvanceOutstandingDto> {
    throw new Error('not implemented');
  }

  outstandingOn(
    _tx: DbTransaction,
    _scope: TxScope,
    _asOf: string,
    _employeeId?: string,
  ): Promise<AdvanceBalance[]> {
    throw new Error('not implemented');
  }
  recordPayrollRecovery(
    _tx: DbTransaction,
    _scope: TxScope,
    _input: { advanceId: string; payrollInputLineId: string; amountNpr: string; entryDate: string },
  ): Promise<void> {
    throw new Error('not implemented');
  }
  applyHandoffDone(
    _tx: DbTransaction,
    _scope: TxScope,
    _handoff: PayoutHandoff,
    _doneAt: Date,
  ): Promise<void> {
    throw new Error('not implemented');
  }
  applyClaimAtApproval(_tx: DbTransaction, _scope: TxScope, _claim: ClaimRow): Promise<ClaimRow> {
    throw new Error('not implemented');
  }
  loadHead(
    _tx: DbTransaction,
    _scope: TxScope,
    _id: string,
    _lock: 'update' | 'share' | null,
  ): Promise<AdvanceHead | null> {
    throw new Error('not implemented');
  }
  openHandoff(
    _tx: DbTransaction,
    _scope: TxScope,
    _row: AdvanceRow,
    _kind: 'advance_disbursement' | 'advance_refund_due' | 'advance_payroll_recovery',
    _amountNpr: string,
  ): Promise<void> {
    throw new Error('not implemented');
  }
}
