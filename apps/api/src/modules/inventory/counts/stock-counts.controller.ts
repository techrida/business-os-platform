import {
  CreateStockCountBodySchema,
  ListStockCountsQuerySchema,
  PutStockCountLinesBodySchema,
  StockCountVersionBodySchema,
  type StockCountListItem,
  type StockCountView,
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
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { setTotalCount } from '../../../platform/list';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { StockCountsService } from './stock-counts.service';

@Controller('v1/inventory/counts')
export class StockCountsController {
  constructor(private readonly service: StockCountsService) {}

  @Get()
  @Can('inventory.stock.read')
  async list(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StockCountListItem[]> {
    const query = parseOr400(ListStockCountsQuerySchema, raw);
    const { rows, total } = await this.service.list(query);
    setTotalCount(res, total);
    return rows;
  }

  @Get(':id')
  @Can('inventory.stock.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<StockCountView> {
    return this.service.get(id);
  }

  @Post()
  @HttpCode(201)
  @Can('inventory.count.manage')
  create(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockCountView> {
    return this.service.create(
      parseOr400(CreateStockCountBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/start')
  @HttpCode(200)
  @Can('inventory.count.manage')
  start(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockCountView> {
    return this.service.start(
      id,
      parseOr400(StockCountVersionBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Put(':id/lines')
  @Can('inventory.count.enter')
  putLines(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockCountView> {
    return this.service.putLines(
      id,
      parseOr400(PutStockCountLinesBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/submit')
  @HttpCode(200)
  @Can('inventory.count.enter')
  submit(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockCountView> {
    return this.service.submit(
      id,
      parseOr400(StockCountVersionBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/review')
  @HttpCode(200)
  @Can('inventory.count.manage')
  review(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockCountView> {
    return this.service.review(
      id,
      parseOr400(StockCountVersionBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Can('inventory.count.manage')
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockCountView> {
    return this.service.cancel(
      id,
      parseOr400(StockCountVersionBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }
}
