// Dated position rows of an employee (P7 unit H03; US-106).
import type {
  CreatePositionAssignmentBody,
  EndAssignmentBody,
  PositionAssignmentDto,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import { EmployeesCaller } from '../employees.caller';
import { EmployeesService } from '../employees.service';

@Injectable()
export class PositionAssignmentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeesCaller,
    private readonly employees: EmployeesService,
  ) {}

  list(employeeId: string): Promise<PositionAssignmentDto[]> {
    void employeeId;
    throw new Error('not implemented');
  }

  add(
    employeeId: string,
    body: CreatePositionAssignmentBody,
    idempotencyKey: string,
  ): Promise<PositionAssignmentDto> {
    void [employeeId, body, idempotencyKey];
    throw new Error('not implemented');
  }

  end(
    employeeId: string,
    assignmentId: string,
    body: EndAssignmentBody,
  ): Promise<PositionAssignmentDto> {
    void [employeeId, assignmentId, body];
    throw new Error('not implemented');
  }
}
