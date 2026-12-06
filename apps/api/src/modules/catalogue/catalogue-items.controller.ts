// HTTP routes of Inventory > Items (P7 S20) and the item form's choices. Thin: parsing here, the rules in the
// service.
import {
  AddCatalogItemPriceBodySchema,
  CatalogVersionBodySchema,
  CreateCatalogItemBodySchema,
  ListCatalogItemsQuerySchema,
  UpdateCatalogItemBodySchema,
  type CatalogItemListItem,
  type CatalogItemOptions,
  type CatalogItemView,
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

import { Can } from '../../platform/authz/decorators';
import { setTotalCount } from '../../platform/list/total-count';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { CatalogueItemsService } from './catalogue-items.service';

@Controller('v1/catalogue/items')
export class CatalogueItemsController {
  constructor(private readonly items: CatalogueItemsService) {}

  @Get()
  @Can('catalogue.read')
  async list(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CatalogItemListItem[]> {
    const { rows, total } = await this.items.list(parseOr400(ListCatalogItemsQuerySchema, raw));
    setTotalCount(res, total);
    return rows;
  }

  @Get(':id')
  @Can('catalogue.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<CatalogItemView> {
    return this.items.get(id);
  }

  @Post()
  @HttpCode(201)
  @Can('catalogue.write')
  create(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<CatalogItemView> {
    const body = parseOr400(CreateCatalogItemBodySchema, raw);
    return this.items.create(body, requireIdempotencyKey(key));
  }

  @Patch(':id')
  @Can('catalogue.write')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<CatalogItemView> {
    const body = parseOr400(UpdateCatalogItemBodySchema, raw);
    return this.items.update(id, body, requireIdempotencyKey(key));
  }

  @Post(':id/retire')
  @HttpCode(200)
  @Can('catalogue.write')
  retire(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<CatalogItemView> {
    const body = parseOr400(CatalogVersionBodySchema, raw);
    return this.items.retire(id, body, requireIdempotencyKey(key));
  }

  @Post(':id/restore')
  @HttpCode(200)
  @Can('catalogue.write')
  restore(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<CatalogItemView> {
    const body = parseOr400(CatalogVersionBodySchema, raw);
    return this.items.restore(id, body, requireIdempotencyKey(key));
  }

  @Post(':id/prices')
  @HttpCode(201)
  @Can('catalogue.price.write')
  addPrice(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<CatalogItemView> {
    const body = parseOr400(AddCatalogItemPriceBodySchema, raw);
    return this.items.addPrice(id, body, requireIdempotencyKey(key));
  }
}

@Controller('v1/catalogue')
export class CatalogueOptionsController {
  constructor(private readonly items: CatalogueItemsService) {}

  /** The units and tax codes the item form offers; the tax-code route refuses a catalogue editor alone. */
  @Get('item-options')
  @Can('catalogue.write')
  itemOptions(): Promise<CatalogItemOptions> {
    return this.items.itemOptions();
  }
}
