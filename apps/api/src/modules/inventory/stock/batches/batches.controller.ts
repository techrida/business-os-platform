// HTTP route of the batch list (P7 unit S24). Read-only.
import { ListStockBatchesQuerySchema, type StockBatchListItem } from '@bos/contracts';
import { Controller, Get, Query, Res } from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../../platform/authz/decorators';
import { setTotalCount } from '../../../../platform/list';
import { parseOr400 } from '../../../approvals/approvals.controller';
import { BatchesReadService } from './batches-read.service';

@Controller('v1/inventory/batches')
export class BatchesController {
  constructor(private readonly batches: BatchesReadService) {}

  /** 200 with one page of batches and the quantity in stock; X-Total-Count is the match count. 400 bad query. */
  @Get()
  @Can('inventory.stock.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StockBatchListItem[]> {
    const { rows, total } = await this.batches.list(parseOr400(ListStockBatchesQuerySchema, query));
    setTotalCount(res, total);
    return rows;
  }
}
