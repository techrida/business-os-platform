// Vendor emails and the purchase_order.issued event (unit S02), shared by sourcing and purchase orders.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { SettingsModule } from '../../platform/settings/settings.module';
import { VendorNoticesService } from './vendor-notices.service';

@Module({
  imports: [NotifyModule, SettingsModule, AuditModule],
  providers: [VendorNoticesService],
  exports: [VendorNoticesService],
})
export class VendorNoticesModule {}
