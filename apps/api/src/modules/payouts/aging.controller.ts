import {
  PayablesAgingQuerySchema,
  PayablesDueQuerySchema,
  VendorStatementQuerySchema,
  type PayablesAgingDto,
  type PayablesDueRowDto,
  type VendorStatementDto,
} from '@bos/contracts';
import { Controller, Get, Param, ParseUUIDPipe, Query, Res } from '@nestjs/common';
import type { Response } from 'express';

import { AnyAuthenticated, Can } from '../../platform/authz/decorators';
import { setTotalCount } from '../../platform/list/total-count';
import { parseOr400 } from '../approvals/approvals.controller';
import { PayablesAgingService } from './aging.service';

@Controller('v1/payables')
export class PayablesAgingController {
  constructor(private readonly aging: PayablesAgingService) {}

  @Get('aging')
  @Can('ap.read')
  report(@Query() raw: unknown): Promise<PayablesAgingDto> {
    return this.aging.aging(parseOr400(PayablesAgingQuerySchema, raw));
  }

  @Get('due')
  @AnyAuthenticated()
  async due(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PayablesDueRowDto[]> {
    const { rows, total } = await this.aging.due(parseOr400(PayablesDueQuerySchema, raw));
    setTotalCount(res, total);
    return rows;
  }

  @Get('vendors/:id/statement')
  @Can('ap.read')
  statement(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() raw: unknown,
  ): Promise<VendorStatementDto[]> {
    return this.aging.vendorStatement(id, parseOr400(VendorStatementQuerySchema, raw));
  }
}
