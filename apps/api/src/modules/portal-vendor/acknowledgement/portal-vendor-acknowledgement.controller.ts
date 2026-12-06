// The vendor's answer to its own purchase order (unit S07); the work is PoAcknowledgementService's.
import {
  AcknowledgePurchaseOrderBodySchema,
  type VendorPortalPoAcknowledgement,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { requestTx } from '../../../platform/db/tx';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { VendorPortalCaller } from '../../portal/vendor-portal.caller';
import { PoAcknowledgementService } from '../../procurement/orders/acknowledgement/po-acknowledgement.service';

@Controller('v1/portal/vendor')
export class PortalVendorAcknowledgementController {
  constructor(
    private readonly acks: PoAcknowledgementService,
    private readonly caller: VendorPortalCaller,
  ) {}

  /** The vendor answers the current version of its own purchase order. */
  @Post('purchase-orders/:id/acknowledgement')
  @HttpCode(201)
  @Can('portal.vendor.submit')
  acknowledge(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ): Promise<VendorPortalPoAcknowledgement> {
    const idempotencyKey = requireIdempotencyKey(key);
    return this.acks.acknowledgeForVendor(
      requestTx(),
      this.caller.current(),
      id,
      parseOr400(AcknowledgePurchaseOrderBodySchema, body),
      idempotencyKey,
    );
  }
}
