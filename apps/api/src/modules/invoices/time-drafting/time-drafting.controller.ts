// HTTP route of T&M drafting (P7 C23): one draft tax invoice from the approved, unbilled hours of a T&M order.
// `invoice.draft` is the gate, as for every other draft. No path parameter: the order is named in the body.
import { DraftInvoiceFromTimeBodySchema, type DraftFromTimeResult } from '@bos/contracts';
import { Body, Controller, Headers, HttpCode, Post } from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { TimeDraftingService } from './time-drafting.service';

@Controller('v1/invoices')
export class TimeDraftingController {
  constructor(private readonly timeDrafting: TimeDraftingService) {}

  /** 201 with the new draft's id. 409 `time_budget_exceeded` carries `details: { shortBy, currency }`. */
  @Post('drafts/from-time')
  @HttpCode(201)
  @Can('invoice.draft')
  fromTime(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<DraftFromTimeResult> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.timeDrafting.fromTime(parseOr400(DraftInvoiceFromTimeBodySchema, body), key);
  }
}
