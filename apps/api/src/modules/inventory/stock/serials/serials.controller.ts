// HTTP routes of the serial register (P7 unit S24): the unit list and one unit with its history. Read-only.
import {
  ListStockSerialsQuerySchema,
  type StockSerialListItem,
  type StockSerialView,
} from '@bos/contracts';
import { Controller, Get, Param, ParseUUIDPipe, Query, Res } from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../../platform/authz/decorators';
import { setTotalCount } from '../../../../platform/list';
import { parseOr400 } from '../../../approvals/approvals.controller';
import { SerialsReadService } from './serials-read.service';

@Controller('v1/inventory/serials')
export class SerialsController {
  constructor(private readonly serials: SerialsReadService) {}

  /** 200 with one page of serial units; X-Total-Count is the match count. 400 bad query. */
  @Get()
  @Can('inventory.stock.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StockSerialListItem[]> {
    const { rows, total } = await this.serials.list(parseOr400(ListStockSerialsQuerySchema, query));
    setTotalCount(res, total);
    return rows;
  }

  /** 200 with the unit and its history. 404 unknown id or another entity's. */
  @Get(':id')
  @Can('inventory.stock.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<StockSerialView> {
    return this.serials.get(id);
  }
}
