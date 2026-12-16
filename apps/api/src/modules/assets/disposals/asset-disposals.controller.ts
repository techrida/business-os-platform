import { DisposeAssetBodySchema } from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { AssetDisposalsService } from './asset-disposals.service';

@Controller('v1/assets')
export class AssetDisposalsController {
  constructor(private readonly disposals: AssetDisposalsService) {}

  @Post(':id/dispose')
  @HttpCode(202)
  @Can('asset.depreciate')
  dispose(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ) {
    return this.disposals.dispose(
      id,
      parseOr400(DisposeAssetBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Get(':id/disposal')
  @Can('asset.read')
  latest(@Param('id', ParseUUIDPipe) id: string) {
    return this.disposals.latest(id);
  }

  @Get(':id/depreciation')
  @Can('asset.read')
  schedule(@Param('id', ParseUUIDPipe) id: string) {
    return this.disposals.schedule(id);
  }
}
