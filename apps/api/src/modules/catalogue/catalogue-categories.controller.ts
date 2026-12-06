// HTTP routes of Settings > Inventory > Item categories (P7 S20). Thin: parsing here, the rules in the service.
import {
  CreateCatalogCategoryBodySchema,
  ListCatalogCategoriesQuerySchema,
  UpdateCatalogCategoryBodySchema,
  type CatalogCategoryView,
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
} from '@nestjs/common';

import { Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { CatalogueCategoriesService } from './catalogue-categories.service';

@Controller('v1/catalogue/categories')
export class CatalogueCategoriesController {
  constructor(private readonly categories: CatalogueCategoriesService) {}

  @Get()
  @Can('catalogue.read')
  list(@Query() raw: unknown): Promise<CatalogCategoryView[]> {
    return this.categories.list(parseOr400(ListCatalogCategoriesQuerySchema, raw));
  }

  @Post()
  @HttpCode(201)
  @Can('catalogue.write')
  create(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<CatalogCategoryView> {
    const body = parseOr400(CreateCatalogCategoryBodySchema, raw);
    return this.categories.create(body, requireIdempotencyKey(key));
  }

  @Patch(':id')
  @Can('catalogue.write')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<CatalogCategoryView> {
    const body = parseOr400(UpdateCatalogCategoryBodySchema, raw);
    return this.categories.update(id, body, requireIdempotencyKey(key));
  }
}
