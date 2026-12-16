// HTTP routes of stock adjustments (P7 unit S32). Thin: parsing here, the rules in StockAdjustmentsService.
import {
  CreateStockAdjustmentBodySchema,
  LinkStockAdjustmentFileBodySchema,
  ListLegacySerialsQuerySchema,
  ListStockAdjustmentsQuerySchema,
  StockAdjustmentVersionBodySchema,
  UpdateStockAdjustmentBodySchema,
  type LegacySerialView,
  type StockAdjustmentListItem,
  type StockAdjustmentView,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Delete,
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
import { StockAdjustmentsService } from './stock-adjustments.service';

@Controller('v1/inventory/adjustments')
export class StockAdjustmentsController {
  constructor(private readonly service: StockAdjustmentsService) {}

  @Get()
  @Can('inventory.stock.read')
  async list(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StockAdjustmentListItem[]> {
    const q = parseOr400(ListStockAdjustmentsQuerySchema, raw);
    const { rows, total } = await this.service.list(q);
    setTotalCount(res, total);
    return rows;
  }

  // Declared before :id so Nest does not route /legacy-serials to ParseUUIDPipe.
  @Get('legacy-serials')
  @Can('inventory.adjustment.request')
  async legacySerials(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LegacySerialView[]> {
    const q = parseOr400(ListLegacySerialsQuerySchema, raw);
    const { rows, total } = await this.service.listLegacySerials(q);
    setTotalCount(res, total);
    return rows;
  }

  @Get(':id')
  @Can('inventory.stock.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<StockAdjustmentView> {
    return this.service.get(id);
  }

  @Post()
  @HttpCode(201)
  @Can('inventory.adjustment.request')
  create(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockAdjustmentView> {
    return this.service.create(
      parseOr400(CreateStockAdjustmentBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Patch(':id')
  @Can('inventory.adjustment.request')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockAdjustmentView> {
    return this.service.update(
      id,
      parseOr400(UpdateStockAdjustmentBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/files')
  @HttpCode(200)
  @Can('inventory.adjustment.request')
  linkFile(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockAdjustmentView> {
    return this.service.linkFile(
      id,
      parseOr400(LinkStockAdjustmentFileBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Delete(':id/files/:documentId')
  @HttpCode(204)
  @Can('inventory.adjustment.request')
  removeFile(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Headers('idempotency-key') key: string | undefined,
  ): Promise<void> {
    return this.service.removeFile(id, documentId, requireIdempotencyKey(key));
  }

  @Post(':id/submit')
  @HttpCode(200)
  @Can('inventory.adjustment.request')
  submit(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockAdjustmentView> {
    return this.service.submit(
      id,
      parseOr400(StockAdjustmentVersionBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/discard')
  @HttpCode(200)
  @Can('inventory.adjustment.request')
  discard(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockAdjustmentView> {
    return this.service.discard(
      id,
      parseOr400(StockAdjustmentVersionBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }
}
