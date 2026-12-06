// HTTP routes of People retention (P7 unit H05): the status of the six data classes and the run history. The periods
// themselves are saved through PUT /v1/admin/settings/:key.
import {
  ListRetentionRunsQuerySchema,
  type RetentionRunDto,
  type RetentionStatusDto,
} from '@bos/contracts';
import { Controller, Get, Inject, Query, Res } from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../platform/authz/decorators';
import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, requestTx, withTx } from '../../platform/db/tx';
import { setTotalCount } from '../../platform/list';
import { parseOr400 } from '../approvals/approvals.controller';
import { RetentionService } from './retention.service';

@Controller('v1/people/retention')
export class PeopleRetentionController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly retention: RetentionService,
  ) {}

  @Get('runs')
  @Can('people.retention.manage')
  async runs(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RetentionRunDto[]> {
    const q = parseOr400(ListRetentionRunsQuerySchema, query);
    const { scope, actor } = requestTx();
    const { items, total } = await withTx(
      this.db,
      scope,
      actor,
      (tx) => this.retention.listRuns(tx, scope, q),
      READ_ONLY,
    );
    setTotalCount(res, total);
    return items;
  }

  @Get('status')
  @Can('people.retention.manage')
  status(): Promise<RetentionStatusDto> {
    const { scope, actor } = requestTx();
    return withTx(this.db, scope, actor, (tx) => this.retention.status(tx, scope), READ_ONLY);
  }
}
