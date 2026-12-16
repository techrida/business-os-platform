// Thin HTTP routes for inventory CSV imports.
import {
  ListStockImportsQuerySchema,
  PreviewOpeningStockImportQuerySchema,
  PreviewStockImportQuerySchema,
  STOCK_IMPORT_MAX_BYTES,
  type StockImportBatch,
  type StockImportDetail,
} from '@bos/contracts';
import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';

import { AnyAuthenticated, Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { readCsvBody } from '../../party-imports/csv-body';
import { InventoryImportsService } from './inventory-imports.service';

@Controller('v1/inventory/imports')
export class InventoryImportsController {
  constructor(private readonly imports: InventoryImportsService) {}

  @Post('items')
  @Can('catalogue.write')
  @HttpCode(201)
  async previewItems(@Query() query: unknown, @Req() req: Request): Promise<StockImportDetail> {
    const { fileName } = parseOr400(PreviewStockImportQuerySchema, query);
    return this.imports.preview(
      'items',
      fileName,
      await readCsvBody(req, STOCK_IMPORT_MAX_BYTES),
      null,
    );
  }

  @Post('opening-stock')
  @Can('inventory.adjustment.request')
  @HttpCode(201)
  async previewOpeningStock(
    @Query() query: unknown,
    @Req() req: Request,
  ): Promise<StockImportDetail> {
    const { fileName, warehouseId } = parseOr400(PreviewOpeningStockImportQuerySchema, query);
    return this.imports.preview(
      'opening_stock',
      fileName,
      await readCsvBody(req, STOCK_IMPORT_MAX_BYTES),
      warehouseId,
    );
  }

  @Get()
  @AnyAuthenticated()
  list(@Query() query: unknown): Promise<StockImportBatch[]> {
    return this.imports.list(parseOr400(ListStockImportsQuerySchema, query));
  }

  @Post(':id/commit')
  @HttpCode(200)
  @AnyAuthenticated()
  commit(@Param('id', ParseUUIDPipe) id: string): Promise<StockImportDetail> {
    return this.imports.commit(id);
  }

  @Post(':id/discard')
  @HttpCode(200)
  @AnyAuthenticated()
  discard(@Param('id', ParseUUIDPipe) id: string): Promise<StockImportDetail> {
    return this.imports.discard(id);
  }

  @Get(':id')
  @AnyAuthenticated()
  get(@Param('id', ParseUUIDPipe) id: string): Promise<StockImportDetail> {
    return this.imports.get(id);
  }
}
