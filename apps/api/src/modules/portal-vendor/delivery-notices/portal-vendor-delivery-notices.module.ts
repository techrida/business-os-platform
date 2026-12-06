// Vendor delivery notices (P7 unit S08): the vendor's routes under /v1/portal/vendor/delivery-notices and the staff
// read under /v1/procurement/purchase-orders/:id/delivery-notices. Imports DocumentsModule (uploads, scan),
// AuditModule and NotifyModule (the warehouse bell notice); the database and AuthzModule are global. The files use the
// `vendor_portal_intake` owner type, whose policy VendorPortalInboxModule registers. Exports the service for S26's
// markReceived.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { DocumentsModule } from '../../../platform/documents/documents.module';
import { NotifyModule } from '../../../platform/notify/notify.module';
import { VendorPortalCaller } from '../../portal/vendor-portal.caller';
import { PoDeliveryNoticesController } from './po-delivery-notices.controller';
import { PortalVendorDeliveryNoticesController } from './portal-vendor-delivery-notices.controller';
import { VendorDeliveryNoticesService } from './vendor-delivery-notices.service';

@Module({
  imports: [DocumentsModule, AuditModule, NotifyModule],
  controllers: [PortalVendorDeliveryNoticesController, PoDeliveryNoticesController],
  providers: [VendorDeliveryNoticesService, VendorPortalCaller],
  exports: [VendorDeliveryNoticesService],
})
export class PortalVendorDeliveryNoticesModule {}
