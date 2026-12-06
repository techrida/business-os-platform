// Warehouses and their locations (unit S21): Settings > Warehouses and the picker reads. The database and authz
// are global; AuditModule gives AuditService.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { WarehousesCaller } from './warehouses.caller';
import { WarehousesController } from './warehouses.controller';
import { WarehousesService } from './warehouses.service';

@Module({
  imports: [AuditModule],
  controllers: [WarehousesController],
  providers: [WarehousesService, WarehousesCaller],
  exports: [WarehousesService],
})
export class WarehousesModule {}
