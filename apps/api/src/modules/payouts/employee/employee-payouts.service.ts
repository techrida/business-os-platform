import {
  EMPLOYEE_PAYABLE_KINDS,
  type DocumentVersionDto,
  type EmployeePayableDto,
  type EmployeePayableListQuery,
  type EmployeePayoutProofFileBody,
  type PayoutDetailDto,
  type RecordEmployeePayoutBody,
} from '@bos/contracts';
import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import type { Readable } from 'node:stream';

import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { EmployeeBankAccountsService } from '../../employees/employee-bank-accounts.service';
import { ExpensePayoutPort } from '../../expenses/handoffs/expense-payout.port';
import { PayoutReadService } from '../payout-read.service';
import { PayoutsService } from '../payouts.service';
import { EmployeePayoutsCaller } from './employee-payouts.caller';

@Injectable()
export class EmployeePayoutsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeePayoutsCaller,
    _audit: AuditService,
    _documents: DocumentsService,
    _notify: NotifyService,
    private readonly handoffs: ExpensePayoutPort,
    private readonly bankAccounts: EmployeeBankAccountsService,
    _payouts: PayoutsService,
    private readonly read: PayoutReadService,
  ) {}

  async list(
    query: EmployeePayableListQuery,
  ): Promise<{ rows: EmployeePayableDto[]; total: number }> {
    const context = this.caller.current();
    this.assertMayPay(context.principal);
    const { scope, actor } = context;
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const handoffs = await this.handoffs.listOpenHandoffs(tx, scope, {
          status: ['open', 'picked'],
          kind: query.kind ? [query.kind] : EMPLOYEE_PAYABLE_KINDS,
          ...(query.employeeId === undefined ? {} : { employeeId: query.employeeId }),
        });
        handoffs.sort(
          (a, b) =>
            a.employeeName.localeCompare(b.employeeName) ||
            a.sourceNumber.localeCompare(b.sourceNumber),
        );
        const total = handoffs.length;
        const page = handoffs.slice(query.offset, query.offset + query.limit);
        const bankLast4ByEmployee = new Map<string, string | null>();
        for (const handoff of page) {
          if (handoff.direction !== 'pay_employee' || bankLast4ByEmployee.has(handoff.employeeId)) {
            continue;
          }
          const account = await this.bankAccounts.primaryAccountFor(tx, scope, handoff.employeeId);
          bankLast4ByEmployee.set(handoff.employeeId, account?.last4 ?? null);
        }
        const rows = page.map((handoff): EmployeePayableDto => ({
          handoffId: handoff.id,
          kind: handoff.kind,
          sourceNumber: handoff.sourceNumber,
          employeeId: handoff.employeeId,
          employeeName: handoff.employeeName,
          direction: handoff.direction === 'pay_employee' ? 'pay' : 'collect',
          amountNpr: handoff.amountNpr,
          status: handoff.status,
          payoutId: handoff.financeRefId,
          bankLast4:
            handoff.direction === 'pay_employee'
              ? (bankLast4ByEmployee.get(handoff.employeeId) ?? null)
              : null,
          version: handoff.version,
        }));
        return { rows, total };
      },
      READ_ONLY,
    );
  }

  record(_body: RecordEmployeePayoutBody, _idempotencyKey: string): Promise<PayoutDetailDto> {
    throw new Error('not implemented');
  }

  createProofFile(
    _body: EmployeePayoutProofFileBody,
  ): Promise<{ documentId: string; versionId: string; uploadPath: string }> {
    throw new Error('not implemented');
  }

  receiveProofFile(
    _documentId: string,
    _versionId: string,
    _src: Readable,
    _contentLength: number,
  ): Promise<DocumentVersionDto> {
    throw new Error('not implemented');
  }

  private assertMayPay(principal: Principal | undefined): void {
    const decision = principal ? can(principal, 'expense.read') : undefined;
    if (!decision?.allowed || decision.scope !== 'all') {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Your roles do not include employee payments',
      });
    }
  }
}
