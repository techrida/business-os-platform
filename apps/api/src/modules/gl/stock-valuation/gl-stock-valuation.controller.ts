import {
  StartStockValuationBodySchema,
  type StartStockValuationBody,
  type StockValuationDto,
} from '@bos/contracts';
import { Body, Controller, Get, Headers, HttpCode, Post } from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { GlStockValuationCaller } from './gl-stock-valuation.caller';
import { GlStockValuationService } from './gl-stock-valuation.service';

@Controller('v1/gl')
export class GlStockValuationController {
  constructor(
    private readonly service: GlStockValuationService,
    private readonly caller: GlStockValuationCaller,
  ) {}

  @Get('stock-valuation')
  @Can('gl.account.read')
  get(): Promise<StockValuationDto> {
    const { scope, actor } = this.caller.current();
    return this.service.read(scope, actor);
  }

  @Post('stock-valuation/start')
  @HttpCode(200)
  @Can('gl.books.manage')
  start(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<StockValuationDto> {
    const body: StartStockValuationBody = parseOr400(StartStockValuationBodySchema, raw);
    const { scope, actor } = this.caller.current();
    return this.service.start(scope, actor, requireIdempotencyKey(key), body);
  }
}
