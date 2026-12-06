// Identity numbers of an employee (P7 unit H02; AC-6): sealed with the field cipher, the row id as AAD, shown as their
// last four. A reveal is audited. The value is never returned except by reveal, and never logged.
import type {
  EmployeeIdentifierDto,
  EmployeeIdentifierKind,
  RevealedValueDto,
  SetEmployeeIdentifierBody,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import { FieldCipher } from '../../platform/crypto/field-cipher';
import { DB, type Db } from '../../platform/db/db.module';
import { EmployeesCaller } from './employees.caller';
import { EmployeesService } from './employees.service';

@Injectable()
export class EmployeeIdentifiersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeesCaller,
    private readonly cipher: FieldCipher,
    private readonly audit: AuditService,
    private readonly employees: EmployeesService,
  ) {}

  set(
    employeeId: string,
    kind: EmployeeIdentifierKind,
    body: SetEmployeeIdentifierBody,
  ): Promise<EmployeeIdentifierDto> {
    throw new Error('not implemented');
  }

  reveal(employeeId: string, kind: EmployeeIdentifierKind): Promise<RevealedValueDto> {
    throw new Error('not implemented');
  }
}
