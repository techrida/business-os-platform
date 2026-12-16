// HTTP routes of stock returns (P7 unit S34). Thin: parsing here, the rules in CustomerReturnsService.
import {
  CancelStockReturnBodySchema,
  CreateCustomerReturnBodySchema,
  DisposeStockReturnLineBodySchema,
  LinkStockReturnCreditBodySchema,
  ListStockReturnsQuerySchema,
  ReceiveCustomerReturnBodySchema,
  StockReturnVersionBodySchema,
  type StockReturnListItem,
  type StockReturnView,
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

import { Can } from '../../../platform/authz/decorators';
import { setTotalCount } from '../../../platform/list';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { CustomerReturnsService } from './customer-returns.service';
import { StockReturnsReadService } from './stock-returns-read.service';

@Controller('v1/inventory/returns')
export class StockReturnsController {
  constructor(
    private readonly returns: CustomerReturnsService,
    private readonly read: StockReturnsReadService,
  ) {}

  @Get()
  @Can('inventory.stock.read')
  async list(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StockReturnListItem[]> {
    const q = parseOr400(ListStockReturnsQuerySchema, raw);
    const { rows, total } = await this.read.list(q);
    setTotalCount(res, total);
    return rows;
  }

  @Get(':id')
  @Can('inventory.stock.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<StockReturnView> {
    return this.read.get(id);
  }

  // Declared before :id routes so Nest does not route /customer to ParseUUIDPipe.
  @Post('customer')
  @HttpCode(201)
  @Can('inventory.return.manage')
  createCustomer(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockReturnView> {
    return this.returns.create(
      parseOr400(CreateCustomerReturnBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/authorise')
  @HttpCode(200)
  @Can('inventory.return.manage')
  authorise(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockReturnView> {
    return this.returns.authorise(
      id,
      parseOr400(StockReturnVersionBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Can('inventory.return.manage')
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockReturnView> {
    return this.returns.cancel(
      id,
      parseOr400(CancelStockReturnBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/receive')
  @HttpCode(200)
  @Can('inventory.stock.move')
  receive(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockReturnView> {
    return this.returns.receive(
      id,
      parseOr400(ReceiveCustomerReturnBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/lines/:lineId/disposition')
  @HttpCode(200)
  @Can('inventory.stock.move')
  dispose(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lineId', ParseUUIDPipe) lineId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockReturnView> {
    return this.returns.dispose(
      id,
      lineId,
      parseOr400(DisposeStockReturnLineBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/credit')
  @HttpCode(200)
  @Can('inventory.return.manage')
  credit(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockReturnView> {
    return this.returns.linkCredit(
      id,
      parseOr400(LinkStockReturnCreditBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }
}
