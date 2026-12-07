// HTTP routes of recurring orders (P7 C21). Thin on purpose: parsing and every rule are in RecurrenceService, which
// looks the order up in the acting entity before it reads the body. POSTs and the PUT need an Idempotency-Key.
import { type RecurrenceDto } from '@bos/contracts';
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
} from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { RecurrenceService } from './recurrence.service';

@Controller('v1/sales-orders')
export class RecurrenceController {
  constructor(private readonly recurrence: RecurrenceService) {}

  /** 200 with the RecurrenceDto of a DRAFT recurring order, its dated lines replaced. 409 for a confirmed or non-recurring order; 400 when the periods do not add up to the order total. */
  @Put(':id/recurrence')
  @Can('sales_order.confirm')
  put(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<RecurrenceDto> {
    return this.recurrence.put(id, body, requireIdempotencyKey(idempotencyKey));
  }

  /** 200 with the RecurrenceDto. 404 for an order outside the entity or with no recurrence. */
  @Get(':id/recurrence')
  @Can('sales_order.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<RecurrenceDto> {
    return this.recurrence.get(id);
  }

  /** 200 with the RecurrenceDto after the next term was added. 409 when ended, not renewable, stale or not open. */
  @Post(':id/recurrence/renew')
  @HttpCode(200)
  @Can('sales_order.confirm')
  renew(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<RecurrenceDto> {
    return this.recurrence.renew(id, body, requireIdempotencyKey(idempotencyKey));
  }

  /** 200 with the RecurrenceDto after its planned periods were cancelled. 409 when already ended, stale or not open. */
  @Post(':id/recurrence/end')
  @HttpCode(200)
  @Can('sales_order.confirm')
  end(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<RecurrenceDto> {
    return this.recurrence.end(id, body, requireIdempotencyKey(idempotencyKey));
  }
}
