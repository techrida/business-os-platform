// HTTP routes for reorder rules and alerts (P7 unit S36).
import {
  ListReorderAlertsQuerySchema,
  ListReorderRulesQuerySchema,
  PutReorderRuleBodySchema,
  RaiseReorderPurchaseRequestBodySchema,
  type ReorderAlertView,
  type ReorderRuleView,
  type RaiseReorderPurchaseRequestResult,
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
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { setTotalCount } from '../../../platform/list';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { ReorderService } from './reorder.service';

@Controller('v1/inventory')
export class ReorderController {
  constructor(private readonly reorder: ReorderService) {}

  @Get('reorder-rules')
  @Can('inventory.reorder.manage')
  async listRules(
    @Query() query: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReorderRuleView[]> {
    const result = await this.reorder.listRules(parseOr400(ListReorderRulesQuerySchema, query));
    setTotalCount(response, result.total);
    return result.rows;
  }

  @Put('reorder-rules')
  @Can('inventory.reorder.manage')
  putRule(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<ReorderRuleView> {
    const body = parseOr400(PutReorderRuleBodySchema, raw);
    return this.reorder.putRule(body, requireIdempotencyKey(key));
  }

  @Get('reorder-alerts')
  @Can('inventory.reorder.manage')
  async listAlerts(
    @Query() query: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReorderAlertView[]> {
    const result = await this.reorder.listAlerts(parseOr400(ListReorderAlertsQuerySchema, query));
    setTotalCount(response, result.total);
    return result.rows;
  }

  @Post('reorder-alerts/:id/purchase-request')
  @HttpCode(201)
  @Can('inventory.reorder.manage')
  async raise(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<RaiseReorderPurchaseRequestResult> {
    // Hide body validation details until this tenant/entity has proved it can address the alert id.
    await this.reorder.assertAlertExists(id);
    const body = parseOr400(RaiseReorderPurchaseRequestBodySchema, raw);
    return this.reorder.raisePurchaseRequest(id, body, requireIdempotencyKey(key));
  }
}
