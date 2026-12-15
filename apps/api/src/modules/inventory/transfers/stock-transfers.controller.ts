import {
  CreateStockTransferBodySchema,
  DispatchStockTransferBodySchema,
  ListStockTransfersQuerySchema,
  ReceiveStockTransferBodySchema,
  StockTransferVersionBodySchema,
  UpdateStockTransferBodySchema,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { setTotalCount } from '../../../platform/list';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { StockTransfersService } from './stock-transfers.service';

@Controller('v1/inventory/transfers')
export class StockTransfersController {
  constructor(private readonly transfers: StockTransfersService) {}

  @Get()
  @Can('inventory.stock.read')
  async list(@Query() raw: unknown, @Res({ passthrough: true }) res: Response) {
    const { rows, total } = await this.transfers.list(
      parseOr400(ListStockTransfersQuerySchema, raw),
    );
    setTotalCount(res, total);
    return rows;
  }

  @Get(':id')
  @Can('inventory.stock.read')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.transfers.get(id);
  }

  @Post()
  @HttpCode(201)
  @Can('inventory.stock.move')
  create(@Headers('idempotency-key') key: string | undefined, @Body() raw: unknown) {
    const body = parseOr400(CreateStockTransferBodySchema, raw);
    return this.transfers.create(body, requireIdempotencyKey(key));
  }

  @Patch(':id')
  @Can('inventory.stock.move')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ) {
    await this.transfers.get(id);
    const body = parseOr400(UpdateStockTransferBodySchema, raw);
    return this.transfers.update(id, body, requireIdempotencyKey(key));
  }

  @Post(':id/dispatch')
  @HttpCode(200)
  @Can('inventory.stock.move')
  async dispatch(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ) {
    await this.transfers.get(id);
    const body = parseOr400(DispatchStockTransferBodySchema, raw);
    return this.transfers.dispatch(id, body, requireIdempotencyKey(key));
  }

  @Post(':id/receive')
  @HttpCode(200)
  @Can('inventory.stock.move')
  async receive(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ) {
    await this.transfers.get(id);
    const body = parseOr400(ReceiveStockTransferBodySchema, raw);
    return this.transfers.receive(id, body, requireIdempotencyKey(key));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Can('inventory.stock.move')
  async cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ) {
    await this.transfers.get(id);
    const body = parseOr400(StockTransferVersionBodySchema, raw);
    return this.transfers.cancel(id, body, requireIdempotencyKey(key));
  }
}
