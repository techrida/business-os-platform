// The caller's "My work" tiles (P7 unit H02): GET /v1/me/work-summary, for staff only (403 for a portal caller).
import type { WorkSummaryDto } from '@bos/contracts';
import { Controller, Get, Inject } from '@nestjs/common';

import { AnyAuthenticated } from '../../platform/authz/decorators';
import { DB, type Db } from '../../platform/db/db.module';
import { EmployeesService } from '../employees/employees.service';
import { WorkSummaryService } from './work-summary.service';

@AnyAuthenticated()
@Controller('v1/me/work-summary')
export class WorkSummaryController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly summary: WorkSummaryService,
    private readonly employees: EmployeesService,
  ) {}

  @Get()
  get(): Promise<WorkSummaryDto> {
    throw new Error('not implemented');
  }
}
