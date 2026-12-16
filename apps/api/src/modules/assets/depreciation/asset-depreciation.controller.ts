import {
  CreateDepreciationRunBodySchema,
  limitOffset,
  ReasonVersionBodySchema,
  VersionBodySchema,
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
import { z } from 'zod';

import { Can } from '../../../platform/authz/decorators';
import { setTotalCount } from '../../../platform/list';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { AssetDepreciationService } from './asset-depreciation.service';

const ListQuerySchema = z.strictObject(limitOffset());

@Controller('v1/asset-depreciation-runs')
export class AssetDepreciationController {
  constructor(private readonly runs: AssetDepreciationService) {}

  @Get()
  @Can('asset.read')
  async list(
    @Query() raw: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<Awaited<ReturnType<AssetDepreciationService['list']>>['items']> {
    const query = parseOr400(ListQuerySchema, raw);
    const result = await this.runs.list(query);
    setTotalCount(response, result.total);
    return result.items;
  }

  @Get(':id')
  @Can('asset.read')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.runs.detail(id);
  }

  @Post()
  @HttpCode(201)
  @Can('asset.depreciate')
  create(@Headers('idempotency-key') key: string | undefined, @Body() raw: unknown) {
    return this.runs.create(
      parseOr400(CreateDepreciationRunBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/submit')
  @HttpCode(200)
  @Can('asset.depreciate')
  submit(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ) {
    return this.runs.submit(id, parseOr400(VersionBodySchema, raw), requireIdempotencyKey(key));
  }

  @Post(':id/reverse')
  @HttpCode(200)
  @Can('asset.depreciate')
  reverse(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ) {
    return this.runs.reverse(
      id,
      parseOr400(ReasonVersionBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }
}
