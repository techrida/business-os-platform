import {
  DispatchDeliveryOrderBodySchema,
  type DeliveryGateStatus,
  type DeliveryOrderView,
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
} from '@nestjs/common';

import { Can } from '../../../../platform/authz/decorators';
import { parseOr400 } from '../../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../../customers/customers.types';
import { DeliveryDispatchService } from './delivery-dispatch.service';

@Controller('v1/inventory/delivery-orders')
export class DeliveryDispatchController {
  constructor(private readonly service: DeliveryDispatchService) {}

  @Get(':id/hold')
  @Can('inventory.stock.read')
  hold(@Param('id', ParseUUIDPipe) id: string): Promise<DeliveryGateStatus> {
    return this.service.hold(id);
  }

  @Post(':id/dispatch')
  @HttpCode(200)
  @Can('inventory.delivery.dispatch')
  dispatch(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<DeliveryOrderView> {
    return this.service.dispatch(
      id,
      parseOr400(DispatchDeliveryOrderBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }
}
