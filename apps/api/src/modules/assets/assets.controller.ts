import {
  ActivateAssetBodySchema,
  AssetListQuerySchema,
  AssetSourceSearchQuerySchema,
  AssignAssetBodySchema,
  CreateAssetBodySchema,
  UpdateAssetBodySchema,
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
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { setTotalCount } from '../../platform/list/total-count';
import { AssetsService } from './assets.service';
@Controller('v1/assets')
export class AssetsController {
  constructor(private readonly service: AssetsService) {}
  @Get() @Can('asset.read') async list(
    @Query() q: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.service.list(parseOr400(AssetListQuerySchema, q));
    setTotalCount(res, result.total);
    return result.items;
  }
  @Post('export') @HttpCode(200) @Can('asset.read') export(@Body() q: unknown) {
    return this.service.export(parseOr400(AssetListQuerySchema, q ?? {}));
  }
  @Get('sources') @Can('asset.write') sources(@Query() q: unknown) {
    return this.service.searchSources(parseOr400(AssetSourceSearchQuerySchema, q));
  }
  @Get(':id') @Can('asset.read') get(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(id);
  }
  @Post() @HttpCode(201) @Can('asset.write') create(
    @Body() b: unknown,
    @Headers('idempotency-key') k?: string,
  ) {
    return this.service.create(parseOr400(CreateAssetBodySchema, b), requireIdempotencyKey(k));
  }
  @Patch(':id') @Can('asset.write') update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: unknown,
    @Headers('idempotency-key') k?: string,
  ) {
    return this.service.update(id, parseOr400(UpdateAssetBodySchema, b), requireIdempotencyKey(k));
  }
  @Post(':id/activate') @HttpCode(200) @Can('asset.write') activate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: unknown,
    @Headers('idempotency-key') k?: string,
  ) {
    return this.service.activate(
      id,
      parseOr400(ActivateAssetBodySchema, b),
      requireIdempotencyKey(k),
    );
  }
  @Post(':id/assign') @HttpCode(200) @Can('asset.write') assign(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: unknown,
    @Headers('idempotency-key') k?: string,
  ) {
    return this.service.assign(id, parseOr400(AssignAssetBodySchema, b), requireIdempotencyKey(k));
  }
}
