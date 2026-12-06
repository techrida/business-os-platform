// Staff read of a purchase order's delivery notices (P7 unit S08). Any signed-in staff member reaches the handler; the
// service answers 403 unless the caller holds procurement.receipt.confirm or procurement.po.issue, then 404 for a PO
// that is not in the caller's entity.
import type { VendorDeliveryNoticeView } from '@bos/contracts';
import { Controller, Get, Param } from '@nestjs/common';

import { AnyAuthenticated } from '../../../platform/authz/decorators';
import { VendorDeliveryNoticesService } from './vendor-delivery-notices.service';

@Controller('v1/procurement/purchase-orders')
export class PoDeliveryNoticesController {
  constructor(private readonly notices: VendorDeliveryNoticesService) {}

  @Get(':id/delivery-notices')
  @AnyAuthenticated()
  listForPurchaseOrder(@Param('id') id: string): Promise<VendorDeliveryNoticeView[]> {
    return this.notices.listForPurchaseOrder(id);
  }
}
