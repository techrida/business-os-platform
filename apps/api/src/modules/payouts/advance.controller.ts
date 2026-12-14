import {
  ApplyVendorAdvanceBodySchema,
  VendorAdvanceListQuerySchema,
  type AdvanceOrderOptionDto,
  type VendorAdvanceDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';

import { AnyAuthenticated, Can } from '../../platform/authz/decorators';
import { setTotalCount } from '../../platform/list';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { PayoutAdvanceService } from './advance.service';

export const AdvanceOrdersQuerySchema = z.strictObject({ vendorId: z.guid().optional() });

@Controller('v1/payables/vendor-advances')
export class VendorAdvancesController {
  constructor(private readonly advances: PayoutAdvanceService) {}

  @Get()
  @AnyAuthenticated()
  list(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<VendorAdvanceDto[]> {
    return this.advances
      .list(parseOr400(VendorAdvanceListQuerySchema, raw))
      .then(({ rows, total }) => {
        setTotalCount(res, total);
        return rows;
      });
  }

  @Get('orders')
  @Can('payables.payment.request')
  orders(@Query() raw: unknown): Promise<AdvanceOrderOptionDto[]> {
    return this.advances.orders(parseOr400(AdvanceOrdersQuerySchema, raw));
  }

  @Post(':openItemId/apply')
  @Can('payables.payout.record')
  @HttpCode(200)
  apply(
    @Param('openItemId', ParseUUIDPipe) openItemId: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ): Promise<VendorAdvanceDto> {
    return this.advances.apply(
      openItemId,
      parseOr400(ApplyVendorAdvanceBodySchema, body),
      requireIdempotencyKey(key),
    );
  }
}
