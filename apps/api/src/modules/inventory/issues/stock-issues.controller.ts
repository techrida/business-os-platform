// HTTP routes of stock issues (P7 unit S30). Parsing stays here; stock and posting rules live in the service.
import {
  CreateStockIssueBodySchema,
  ListIssueProjectsQuerySchema,
  ListStockIssuesQuerySchema,
  PostStockIssueBodySchema,
  ReverseStockIssueBodySchema,
  StockIssueVersionBodySchema,
  UpdateStockIssueBodySchema,
  type IssueProjectOption,
  type StockIssueListItem,
  type StockIssueView,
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
import { StockIssuesService } from './stock-issues.service';

@Controller('v1/inventory/issues')
export class StockIssuesController {
  constructor(private readonly service: StockIssuesService) {}

  @Get()
  @Can('inventory.stock.read')
  async list(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StockIssueListItem[]> {
    const query = parseOr400(ListStockIssuesQuerySchema, raw);
    const { rows, total } = await this.service.list(query);
    setTotalCount(res, total);
    return rows;
  }

  @Get('projects')
  @Can('inventory.stock.move')
  projects(@Query() raw: unknown): Promise<IssueProjectOption[]> {
    return this.service.projects(parseOr400(ListIssueProjectsQuerySchema, raw));
  }

  @Get(':id')
  @Can('inventory.stock.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<StockIssueView> {
    return this.service.get(id);
  }

  @Post()
  @HttpCode(201)
  @Can('inventory.stock.move')
  create(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockIssueView> {
    return this.service.create(
      parseOr400(CreateStockIssueBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Patch(':id')
  @Can('inventory.stock.move')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockIssueView> {
    await this.service.assertExists(id);
    return this.service.update(
      id,
      parseOr400(UpdateStockIssueBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/post')
  @HttpCode(200)
  @Can('inventory.stock.move')
  async post(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockIssueView> {
    await this.service.assertExists(id);
    return this.service.post(
      id,
      parseOr400(PostStockIssueBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/discard')
  @HttpCode(200)
  @Can('inventory.stock.move')
  async discard(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockIssueView> {
    await this.service.assertExists(id);
    return this.service.discard(
      id,
      parseOr400(StockIssueVersionBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/reverse')
  @HttpCode(201)
  @Can('inventory.stock.move')
  async reverse(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockIssueView> {
    await this.service.assertExists(id);
    return this.service.reverse(
      id,
      parseOr400(ReverseStockIssueBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }
}
