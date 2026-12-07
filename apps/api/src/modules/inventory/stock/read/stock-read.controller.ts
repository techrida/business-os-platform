// HTTP routes of Inventory > Stock (P7 unit S23): the on-hand and movement lists. Reads only.
import {
  ListStockMovementsQuerySchema,
  ListStockQuerySchema,
  type StockMovementRow,
  type StockRow,
} from '@bos/contracts';
import { Controller, Get, Query, Res } from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../../platform/authz/decorators';
import { setTotalCount } from '../../../../platform/list/total-count';
import { parseOr400 } from '../../../approvals/approvals.controller';
import { StockReadService } from './stock-read.service';

@Controller('v1/inventory')
export class StockReadController {
  constructor(private readonly reads: StockReadService) {}

  @Get('stock')
  @Can('inventory.stock.read')
  async listStock(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StockRow[]> {
    const { rows, total } = await this.reads.listStock(parseOr400(ListStockQuerySchema, query));
    setTotalCount(res, total);
    return rows;
  }

  @Get('movements')
  @Can('inventory.stock.read')
  async listMovements(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StockMovementRow[]> {
    const { rows, total } = await this.reads.listMovements(
      parseOr400(ListStockMovementsQuerySchema, query),
    );
    setTotalCount(res, total);
    return rows;
  }
}
