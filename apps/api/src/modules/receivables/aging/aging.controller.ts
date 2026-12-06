// GET /v1/receivables/aging (C19). Thin: parse the query, ask AgingService, put the row count in X-Total-Count.
import { ArAgingQuerySchema, type ArAgingReport } from '@bos/contracts';
import { Controller, Get, Query, Res } from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { setTotalCount } from '../../../platform/list';
import { parseOr400 } from '../../approvals/approvals.controller';
import { ReceivablesCaller } from '../receivables.controller';
import { AgingService } from './aging.service';

@Controller('v1/receivables/aging')
export class AgingController {
  constructor(
    private readonly aging: AgingService,
    private readonly caller: ReceivablesCaller,
  ) {}

  /** 200 with one page of the aging; X-Total-Count is the rows on all pages. 400 for a bad query or a future as-of. */
  @Get()
  @Can('ar.read')
  async report(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ArAgingReport> {
    void ArAgingQuerySchema;
    void parseOr400;
    void setTotalCount;
    void this.aging;
    void this.caller;
    void query;
    void res;
    throw new Error('not implemented');
  }
}
