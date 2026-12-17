import {
  CreateAssetClassBodySchema,
  UpdateAssetClassBodySchema,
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
  Patch,
  Post,
} from '@nestjs/common';
import { Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { AssetClassesService } from './asset-classes.service';
@Controller('v1/asset-classes')
export class AssetClassesController {
  constructor(private readonly service: AssetClassesService) {}
  @Get() @Can('asset.read') list() {
    return this.service.list();
  }
  @Post() @Can('asset.write') create(
    @Body() raw: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.service.create(
      parseOr400(CreateAssetClassBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }
  @Patch(':id') @Can('asset.write') update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() raw: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.service.update(
      id,
      parseOr400(UpdateAssetClassBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }
  @Post(':id/retire') @HttpCode(200) @Can('asset.write') retire(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() raw: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.service.retire(id, parseOr400(VersionBodySchema, raw), requireIdempotencyKey(key));
  }
}
