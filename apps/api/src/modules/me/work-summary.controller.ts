// The caller's "My work" tiles and, for a manager, the "My team" block (P7 units H02, H10): GET /v1/me/work-summary,
// for staff only (403 for a portal caller).
import type { WorkSummaryDto } from '@bos/contracts';
import { Controller, ForbiddenException, Get, Inject } from '@nestjs/common';

import { AnyAuthenticated } from '../../platform/authz/decorators';
import { principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, requestTx, withTx } from '../../platform/db/tx';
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
  async get(): Promise<WorkSummaryDto> {
    const p = principal();
    if (p.orgKind !== 'staff')
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: 'no_permission',
      });
    const { scope, actor } = requestTx();
    const mine = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => await this.employees.employeeForUser(tx, scope, p.userId),
      READ_ONLY,
    );
    const employeeId = mine?.id ?? null;
    const tiles = await this.summary.tilesFor(p, employeeId);
    const team = await this.summary.teamFor(p, employeeId);
    return { employeeId, tiles, team };
  }
}
