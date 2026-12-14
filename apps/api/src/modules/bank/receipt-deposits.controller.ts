import {
  AssignDepositAccountBodySchema,
  UnassignedDepositListQuerySchema,
  type UnassignedDepositDto,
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

import { Can } from '../../platform/authz/decorators';
import { setTotalCount } from '../../platform/list';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { ReceiptDepositsService } from './receipt-deposits.service';

@Controller('v1/receipt-deposits')
export class ReceiptDepositsController {
  constructor(private readonly deposits: ReceiptDepositsService) {}

  @Get('unassigned')
  @Can('payment.read')
  async listUnassigned(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<UnassignedDepositDto[]> {
    const result = await this.deposits.listUnassigned(
      parseOr400(UnassignedDepositListQuerySchema, raw),
    );
    setTotalCount(res, result.total);
    return result.items;
  }

  @Post(':paymentId/assign')
  @HttpCode(200)
  @Can('payment.verify')
  assign(
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<UnassignedDepositDto> {
    return this.deposits.assign(
      paymentId,
      parseOr400(AssignDepositAccountBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }
}
