// Item and opening stock CSV imports (P7 unit S38): preview, commit and discard.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { CatalogueModule } from '../../catalogue/catalogue.module';
import { AdjustmentsModule } from '../adjustments/adjustments.module';
import { InventoryImportsCaller } from './inventory-imports.caller';
import { InventoryImportsController } from './inventory-imports.controller';
import { InventoryImportsService } from './inventory-imports.service';

@Module({
  imports: [AuditModule, CatalogueModule, AdjustmentsModule],
  controllers: [InventoryImportsController],
  providers: [InventoryImportsService, InventoryImportsCaller],
})
export class InventoryImportsModule {}
