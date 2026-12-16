// Item and opening stock CSV imports (P7 unit S38).
import type {
  ListStockImportsQuery,
  StockImportBatch,
  StockImportDetail,
  StockImportKind,
} from '@bos/contracts';
import { ForbiddenException, Inject, Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db } from '../../../platform/db/db.module';
import { CatalogueItemsService } from '../../catalogue/catalogue-items.service';
import { StockAdjustmentsService } from '../adjustments/stock-adjustments.service';
import { InventoryImportsCaller } from './inventory-imports.caller';

export const INVENTORY_IMPORTS_CLOCK = Symbol('INVENTORY_IMPORTS_CLOCK');

@Injectable()
export class InventoryImportsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly caller: InventoryImportsCaller,
    private readonly items: CatalogueItemsService,
    private readonly adjustments: StockAdjustmentsService,
    private readonly audit: AuditService,
    @Optional() @Inject(INVENTORY_IMPORTS_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  private assertMay(kind: StockImportKind): void {
    const { scope, principal } = this.caller.current();
    this.assertStaff(principal);
    if (kind === 'items') {
      this.authz.assert('catalogue.write', {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
      });
    } else {
      this.authz.assert('inventory.adjustment.request', {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
      });
    }
  }

  private mayList(kind: StockImportKind): boolean {
    try {
      this.assertMay(kind);
      return true;
    } catch (error) {
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
  }

  private assertStaff(p: Principal): void {
    if (p.orgKind !== 'staff') {
      throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: 'no_permission' });
    }
  }

  preview(kind: StockImportKind, _fileName: string, _csv: string, _warehouseId: string | null): Promise<StockImportDetail> {
    this.assertMay(kind);
    throw new Error('not implemented');
  }

  commit(_batchId: string): Promise<StockImportDetail> {
    throw new Error('not implemented');
  }

  discard(_batchId: string): Promise<StockImportDetail> {
    throw new Error('not implemented');
  }

  get(_batchId: string): Promise<StockImportDetail> {
    throw new Error('not implemented');
  }

  list(_query: ListStockImportsQuery): Promise<StockImportBatch[]> {
    throw new Error('not implemented');
  }
}
