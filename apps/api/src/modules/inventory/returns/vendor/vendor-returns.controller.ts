// HTTP routes of returns to vendors (P7 unit S35). Thin: parsing here, the rules in VendorReturnsService.
import {
  CreateVendorReturnBodySchema,
  DispatchVendorReturnBodySchema,
  SettleVendorReturnBodySchema,
  VendorReturnSourceQuerySchema,
  type StockReturnView,
  type VendorReturnSource,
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
} from '@nestjs/common';

import { Can } from '../../../../platform/authz/decorators';
import { parseOr400 } from '../../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../../customers/customers.types';
import { VendorReturnSourceService } from './vendor-return-source.service';
import { VendorReturnsService } from './vendor-returns.service';

@Controller('v1/inventory/returns')
export class VendorReturnsController {
  constructor(
    private readonly returns: VendorReturnsService,
    private readonly sourceService: VendorReturnSourceService,
  ) {}

  @Get('vendor/source')
  @Can('inventory.return.manage')
  source(@Query() raw: unknown): Promise<VendorReturnSource> {
    return this.sourceService.source(parseOr400(VendorReturnSourceQuerySchema, raw));
  }

  @Post('vendor')
  @HttpCode(201)
  @Can('inventory.return.manage')
  create(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockReturnView> {
    return this.returns.create(
      parseOr400(CreateVendorReturnBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/dispatch')
  @HttpCode(200)
  @Can('inventory.stock.move')
  dispatch(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockReturnView> {
    return this.returns.dispatch(
      id,
      parseOr400(DispatchVendorReturnBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/settle')
  @HttpCode(200)
  @Can('inventory.return.manage')
  settle(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockReturnView> {
    return this.returns.settle(
      id,
      parseOr400(SettleVendorReturnBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }
}
