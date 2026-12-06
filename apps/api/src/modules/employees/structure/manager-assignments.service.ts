// Dated manager rows of an employee (P7 unit H03; US-501): functional and project managers.
import type {
  CreateManagerAssignmentBody,
  EndAssignmentBody,
  ManagerAssignmentDto,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import { EmployeesCaller } from '../employees.caller';
import { EmployeesService } from '../employees.service';

@Injectable()
export class ManagerAssignmentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeesCaller,
    private readonly employees: EmployeesService,
  ) {}

  list(employeeId: string): Promise<ManagerAssignmentDto[]> {
    void employeeId;
    throw new Error('not implemented');
  }

  add(
    employeeId: string,
    body: CreateManagerAssignmentBody,
    idempotencyKey: string,
  ): Promise<ManagerAssignmentDto> {
    void [employeeId, body, idempotencyKey];
    throw new Error('not implemented');
  }

  end(
    employeeId: string,
    assignmentId: string,
    body: EndAssignmentBody,
  ): Promise<ManagerAssignmentDto> {
    void [employeeId, assignmentId, body];
    throw new Error('not implemented');
  }
}
