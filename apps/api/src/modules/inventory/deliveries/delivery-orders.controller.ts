// HTTP routes of delivery orders (P7 unit S28). Thin: parsing here, the rules in DeliveryOrdersService.
import {
  CancelDeliveryOrderBodySchema,
  CreateDeliveryOrderBodySchema,
  DeliveryOrderVersionBodySchema,
  DeliveryPlanQuerySchema,
  ListDeliveryOrdersQuerySchema,
  ReserveDeliveryOrderBodySchema,
  UpdateDeliveryOrderBodySchema,
  type DeliveryOrderListItem,
  type DeliveryOrderView,
  type DeliveryPlanView,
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
import { DeliveryOrdersService } from './delivery-orders.service';

@Controller('v1/inventory/delivery-orders')
export class DeliveryOrdersController {
  constructor(private readonly service: DeliveryOrdersService) {}

  @Get()
  @Can('inventory.stock.read')
  async list(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DeliveryOrderListItem[]> {
    const q = parseOr400(ListDeliveryOrdersQuerySchema, raw);
    const { rows, total } = await this.service.list(q);
    setTotalCount(res, total);
    return rows;
  }

  @Get('plan')
  @Can('inventory.delivery.prepare')
  plan(@Query() raw: unknown): Promise<DeliveryPlanView> {
    return this.service.plan(parseOr400(DeliveryPlanQuerySchema, raw));
  }

  @Get(':id')
  @Can('inventory.stock.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<DeliveryOrderView> {
    return this.service.get(id);
  }

  @Post()
  @HttpCode(201)
  @Can('inventory.delivery.prepare')
  create(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<DeliveryOrderView> {
    return this.service.create(
      parseOr400(CreateDeliveryOrderBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Patch(':id')
  @Can('inventory.delivery.prepare')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<DeliveryOrderView> {
    return this.service.update(
      id,
      parseOr400(UpdateDeliveryOrderBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/reserve')
  @HttpCode(200)
  @Can('inventory.delivery.prepare')
  reserve(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<DeliveryOrderView> {
    return this.service.reserve(
      id,
      parseOr400(ReserveDeliveryOrderBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/release')
  @HttpCode(200)
  @Can('inventory.delivery.prepare')
  release(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<DeliveryOrderView> {
    return this.service.release(
      id,
      parseOr400(DeliveryOrderVersionBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Can('inventory.delivery.prepare')
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<DeliveryOrderView> {
    return this.service.cancel(
      id,
      parseOr400(CancelDeliveryOrderBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }
}
