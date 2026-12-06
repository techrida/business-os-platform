// Structure reads (P7 unit H03): the position and manager of employees on a day, the line-manager answer, the
// structure chart and the gaps list.
import type { EmployeeRefDto, LineManagerDto, PeopleGapsDto, StructureDto } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { EmployeesCaller } from '../employees.caller';
import { ReportingLineService } from './reporting-line.service';

export interface EmployeeStructureSummary {
  positionTitle: string | null;
  positionDepartmentId: string | null;
  positionDepartmentName: string | null;
  manager: EmployeeRefDto | null;
}

@Injectable()
export class StructureReadService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeesCaller,
    private readonly line: ReportingLineService,
  ) {}

  // For EmployeesService and MyEmployeeController: the caller opens the transaction.

  summariesFor(
    tx: DbTransaction,
    scope: TxScope,
    employeeIds: readonly string[],
    day: string,
  ): Promise<Map<string, EmployeeStructureSummary>> {
    void [tx, scope, employeeIds, day];
    throw new Error('not implemented');
  }

  lineManagerDto(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    day: string,
  ): Promise<LineManagerDto> {
    void [tx, scope, employeeId, day];
    throw new Error('not implemented');
  }

  // Routes.

  lineManager(employeeId: string, on: string | undefined): Promise<LineManagerDto> {
    void [employeeId, on];
    throw new Error('not implemented');
  }

  structure(on: string | undefined): Promise<StructureDto> {
    void on;
    throw new Error('not implemented');
  }

  gaps(): Promise<PeopleGapsDto> {
    throw new Error('not implemented');
  }
}
