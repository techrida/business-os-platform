// The vendor's answer route (unit S07); the work is PoAcknowledgementService's.
import { Module } from '@nestjs/common';

import { VendorPortalCaller } from '../../portal/vendor-portal.caller';
import { PoAcknowledgementModule } from '../../procurement/orders/acknowledgement/po-acknowledgement.module';
import { PortalVendorAcknowledgementController } from './portal-vendor-acknowledgement.controller';

@Module({
  imports: [PoAcknowledgementModule],
  controllers: [PortalVendorAcknowledgementController],
  providers: [VendorPortalCaller],
})
export class PortalVendorAcknowledgementModule {}
