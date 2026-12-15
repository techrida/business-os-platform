import {
  CancelPayoutBatchBodySchema,
  ConfirmPayoutBatchBodySchema,
  CreatePayoutBatchBodySchema,
  ExportPayoutBatchBodySchema,
  PayoutBatchListQuerySchema,
  type PayoutBatchDetailDto,
  type PayoutBatchDto,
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

import { AnyAuthenticated, Can } from '../../../platform/authz/decorators';
import { setTotalCount } from '../../../platform/list';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { PayoutBatchesService } from './payout-batches.service';

@Controller('v1/payout-batches')
export class PayoutBatchesController {
  constructor(private readonly batches: PayoutBatchesService) {}

  @Get()
  @AnyAuthenticated()
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PayoutBatchDto[]> {
    const { rows, total } = await this.batches.list(parseOr400(PayoutBatchListQuerySchema, query));
    setTotalCount(res, total);
    return rows;
  }

  @Get(':id')
  @AnyAuthenticated()
  get(@Param('id', ParseUUIDPipe) id: string): Promise<PayoutBatchDetailDto> {
    return this.batches.get(id);
  }

  @Post()
  @HttpCode(201)
  @Can('payables.payout.record')
  create(
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ): Promise<PayoutBatchDetailDto> {
    return this.batches.create(
      parseOr400(CreatePayoutBatchBodySchema, body),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/export')
  @HttpCode(200)
  @Can('payables.payout.record')
  export(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ): Promise<PayoutBatchDetailDto> {
    return this.batches.export(
      id,
      parseOr400(ExportPayoutBatchBodySchema, body),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/confirm')
  @HttpCode(200)
  @Can('payables.payout.confirm')
  confirm(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ): Promise<PayoutBatchDetailDto> {
    return this.batches.confirm(
      id,
      parseOr400(ConfirmPayoutBatchBodySchema, body),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Can('payables.payout.record')
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ): Promise<PayoutBatchDetailDto> {
    return this.batches.cancel(
      id,
      parseOr400(CancelPayoutBatchBodySchema, body),
      requireIdempotencyKey(key),
    );
  }
}
