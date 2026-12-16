// Approval subject of a salary change (P7 unit F29): on the final decision the salary row is applied or rejected in
// the approval engine's own transaction. No link (notify templates allow only inbox, memos, quotations, projects).
import { EMPLOYEE_SALARY_CHANGE_DOCUMENT_TYPE } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

import type { DbTransaction } from '../../../platform/db/tx';
import type { ApprovalSubject } from '../../approvals/requests.service';
import { EmployeeSalariesService } from './employee-salaries.service';

@Injectable()
export class EmployeeSalaryChangeSubject implements ApprovalSubject {
  readonly documentType = EMPLOYEE_SALARY_CHANGE_DOCUMENT_TYPE;
  constructor(private readonly salaries: EmployeeSalariesService) {}

  onDecided(
    tx: DbTransaction,
    documentId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    return this.salaries.decide(tx, documentId, outcome);
  }
}
