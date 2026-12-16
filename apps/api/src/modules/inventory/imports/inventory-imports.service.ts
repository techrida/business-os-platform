// Item and opening stock CSV imports (P7 unit S38). The uploaded CSV is read in memory; only checked rows are stored.
import {
  CurrencySchema,
  STOCK_IMPORT_KINDS,
  STOCK_IMPORT_MAX_BYTES,
  StockImportRowSchema,
  type CreateCatalogItemBody,
  type ListStockImportsQuery,
  type StockImportBatch,
  type StockImportDetail,
  type StockImportKind,
  type StockImportRow,
} from '@bos/contracts';
import {
  catalogCategories,
  catalogItems,
  salesUnits,
  scoped,
  stockImportBatches,
  stockSerials,
  users,
  warehouseLocations,
  warehouses,
} from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { Dec } from '@bos/money-rules';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  PayloadTooLargeException,
} from '@nestjs/common';
import { and, desc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';

import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import { can, type ResourceRef } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, withTx, type TxScope } from '../../../platform/db/tx';
import { CatalogueItemsService } from '../../catalogue/catalogue-items.service';
import { StockAdjustmentsService } from '../adjustments/stock-adjustments.service';
import {
  OPENING_STOCK_MAX_LINES,
  STOCK_IMPORT_AUDIT_ENTITY,
  StockImportFileError,
  buildStockRows,
  checkItemRow,
  checkOpeningRow,
  countStockStatuses,
  groupOpeningLines,
  markRepeats,
  readStockCsv,
  type ItemLookups,
  type OpeningLookups,
} from './stock-import.rules';
import { InventoryImportsCaller } from './inventory-imports.caller';

export const INVENTORY_IMPORTS_CLOCK = Symbol('INVENTORY_IMPORTS_CLOCK');

type BatchRow = typeof stockImportBatches.$inferSelect;
const RowsSchema = z.array(StockImportRowSchema);

const batchNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Import not found' });

function toBatch(row: BatchRow, createdByName: string): StockImportBatch {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    fileName: row.fileName,
    rowCount: row.rowCount,
    validCount: row.validCount,
    createdCount: row.createdCount,
    duplicateCount: row.duplicateCount,
    errorCount: row.errorCount,
    warehouseId: row.warehouseId,
    adjustmentId: row.adjustmentId,
    createdByName,
    createdAt: row.createdAt.toISOString(),
    committedAt: row.committedAt?.toISOString() ?? null,
  };
}

@Injectable()
export class InventoryImportsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly caller: InventoryImportsCaller,
    private readonly items: CatalogueItemsService,
    private readonly adjustments: StockAdjustmentsService,
    private readonly audit: AuditService,
    @Optional()
    @Inject(INVENTORY_IMPORTS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** Staff need the same write grant as the corresponding hand-created record. */
  private assertMay(kind: StockImportKind): void {
    const { scope, principal } = this.caller.current();
    this.assertStaff(principal);
    const resource: ResourceRef = {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    };
    if (kind === 'items') this.authz.assert('catalogue.write', resource);
    else this.authz.assert('inventory.adjustment.request', resource);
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
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: 'no_permission',
      });
    }
  }

  async preview(
    kind: StockImportKind,
    fileName: string,
    csv: string,
    warehouseId: string | null,
  ): Promise<StockImportDetail> {
    const { scope, actor, principal } = this.caller.current();
    this.assertMay(kind);
    if (Buffer.byteLength(csv, 'utf8') > STOCK_IMPORT_MAX_BYTES) {
      throw new PayloadTooLargeException({
        code: 'payload_too_large',
        message: 'The file is larger than 2 MB',
      });
    }

    let records: ReturnType<typeof readStockCsv>['records'];
    try {
      records = readStockCsv(kind, csv).records;
    } catch (error) {
      if (error instanceof StockImportFileError) {
        throw new BadRequestException({
          code: 'bad_request',
          reason: 'import_file_invalid',
          message: error.message,
        });
      }
      throw error;
    }

    return withTx(this.db, scope, actor, async (tx) => {
      let rows: StockImportRow[];
      if (kind === 'opening_stock') {
        const [warehouse] = await tx
          .select({ status: warehouses.status })
          .from(warehouses)
          .where(scoped(scope).where(warehouses, eq(warehouses.id, warehouseId!)));
        if (warehouse === undefined || warehouse.status !== 'active') {
          throw new NotFoundException({ code: 'not_found', message: 'Warehouse not found' });
        }
        const openingLookups = await this.openingLookups(
          tx,
          scope,
          warehouseId!,
          records.map((record) => record.cells),
        );
        rows = markRepeats(
          kind,
          buildStockRows(kind, records, (cells) => checkOpeningRow(cells, openingLookups)),
          openingLookups,
        );
        if (groupOpeningLines(rows, openingLookups).length > OPENING_STOCK_MAX_LINES) {
          throw new BadRequestException({
            code: 'bad_request',
            reason: 'import_file_invalid',
            message: 'The file makes more than 500 adjustment lines. Split it by location or item.',
          });
        }
      } else {
        const itemLookups = await this.itemLookups(tx, scope, principal);
        rows = markRepeats(
          kind,
          buildStockRows(kind, records, (cells) => checkItemRow(cells, itemLookups)),
          {},
        );
      }
      const counts = countStockStatuses(rows);
      const [batch] = await tx
        .insert(stockImportBatches)
        .values({
          ...scope,
          kind,
          status: 'previewed',
          fileName,
          ...counts,
          rows,
          warehouseId: kind === 'opening_stock' ? warehouseId : null,
          createdBy: actor.id,
          createdAt: this.clock(),
        })
        .returning();
      if (batch === undefined) throw new Error('stock import: the preview insert returned no row');
      await this.audit.record(tx, {
        action: 'inventory.import.previewed',
        entityType: STOCK_IMPORT_AUDIT_ENTITY,
        entityId: batch.id,
        after: { kind, fileName, ...counts },
      });
      return this.toDetail(tx, batch, principal);
    });
  }

  async commit(batchId: string): Promise<StockImportDetail> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    return withTx(this.db, scope, actor, async (tx) => {
      const [batch] = await tx
        .select()
        .from(stockImportBatches)
        .where(scoped(scope).where(stockImportBatches, eq(stockImportBatches.id, batchId)))
        .for('update');
      if (batch === undefined) throw batchNotFound();
      this.assertMay(batch.kind);
      if (batch.status === 'committed') return this.toDetail(tx, batch, principal);
      if (batch.status === 'discarded') {
        throw new ConflictException({
          code: 'invalid_transition',
          message: 'This import was discarded. Upload the file again.',
        });
      }
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`stock-import:${scope.tenantId}:${batch.kind}`}, 0))`,
      );

      let rows = RowsSchema.parse(batch.rows);
      let itemLookups: ItemLookups | undefined;
      let openingLookups: OpeningLookups | undefined;
      if (batch.kind === 'items') {
        itemLookups = await this.itemLookups(tx, scope, principal);
        rows = rows.map((row): StockImportRow => {
          if (row.status !== 'valid') return row;
          const checked = checkItemRow(row.values, itemLookups!);
          return { ...row, status: checked.status, issues: checked.issues, values: checked.values };
        });
      } else {
        openingLookups = await this.openingLookups(
          tx,
          scope,
          batch.warehouseId!,
          rows.filter((row) => row.status === 'valid').map((row) => row.values),
        );
        rows = rows.map((row): StockImportRow => {
          if (row.status !== 'valid') return row;
          const checked = checkOpeningRow(row.values, openingLookups!);
          return { ...row, status: checked.status, issues: checked.issues, values: checked.values };
        });
      }
      if (!rows.some((row) => row.status === 'valid')) {
        throw new ConflictException({
          code: 'invalid_transition',
          message: 'No row is ready to import.',
        });
      }

      let adjustmentId: string | null = null;
      if (batch.kind === 'items') {
        const output: StockImportRow[] = [];
        for (const row of rows) {
          if (row.status !== 'valid') {
            output.push(row);
            continue;
          }
          const v = row.values;
          const itemType = v.item_type as CreateCatalogItemBody['itemType'];
          const tracking = v.tracking as CreateCatalogItemBody['tracking'];
          const category = v.category_code
            ? itemLookups!.categories.get(v.category_code.toLowerCase())
            : undefined;
          const body: CreateCatalogItemBody = {
            code: v.code!,
            name: v.name!,
            itemType,
            tracking: itemType === 'stock' ? tracking : 'none',
            unitId: itemLookups!.units.get(v.unit!.toLowerCase())!,
            ...(category === undefined ? {} : { categoryId: category.id }),
            ...(v.hs_code ? { hsCode: v.hs_code } : {}),
            ...(v.brand ? { brand: v.brand } : {}),
            ...(v.model ? { model: v.model } : {}),
            ...(v.warranty_months ? { warrantyMonths: Number(v.warranty_months) } : {}),
            isSold: true,
            isPurchased: true,
            ...(v.standard_cost ? { standardCost: v.standard_cost } : {}),
          };
          const initialPrice = v.sale_price
            ? {
                currency: CurrencySchema.parse(v.sale_currency || 'NPR'),
                unitPrice: new Dec(v.sale_price).toFixed(2),
                effectiveFrom: kathmanduDateString(now),
              }
            : null;
          const created = await this.items.createInTx(tx, scope, actor, body, initialPrice);
          output.push({ ...row, status: 'created', recordId: created.id });
        }
        rows = output;
      } else {
        const lines = groupOpeningLines(rows, openingLookups!);
        const adjustment = await this.adjustments.createFromSource(tx, scope, actor, {
          source: 'import',
          sourceId: batch.id,
          reasonCode: 'opening_balance',
          warehouseId: batch.warehouseId!,
          note: `Opening stock from ${batch.fileName}`,
          occurredOn: null,
          evidenceDocumentIds: [],
          sodUserIds: [],
          lines,
          submit: false,
        });
        adjustmentId = adjustment.id;
        rows = rows.map((row): StockImportRow =>
          row.status === 'valid' ? { ...row, status: 'created', recordId: adjustment.id } : row,
        );
      }

      const counts = countStockStatuses(rows);
      const [updated] = await tx
        .update(stockImportBatches)
        .set({
          status: 'committed',
          ...counts,
          rows,
          committedBy: actor.id,
          committedAt: now,
          adjustmentId,
        })
        .where(
          scoped(scope).where(
            stockImportBatches,
            and(eq(stockImportBatches.id, batch.id), eq(stockImportBatches.status, 'previewed')),
          ),
        )
        .returning();
      if (updated === undefined)
        throw new Error('stock import: the preview batch changed before commit');
      await this.audit.record(tx, {
        action: 'inventory.import.committed',
        entityType: STOCK_IMPORT_AUDIT_ENTITY,
        entityId: batch.id,
        after: { kind: batch.kind, fileName: batch.fileName, ...counts, adjustmentId },
      });
      return this.toDetail(tx, updated, principal);
    });
  }

  async discard(batchId: string): Promise<StockImportDetail> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    return withTx(this.db, scope, actor, async (tx) => {
      const [batch] = await tx
        .select()
        .from(stockImportBatches)
        .where(scoped(scope).where(stockImportBatches, eq(stockImportBatches.id, batchId)))
        .for('update');
      if (batch === undefined) throw batchNotFound();
      this.assertMay(batch.kind);
      if (batch.status === 'discarded') return this.toDetail(tx, batch, principal);
      if (batch.status === 'committed') {
        throw new ConflictException({
          code: 'invalid_transition',
          message: 'This import is already done.',
        });
      }
      const [updated] = await tx
        .update(stockImportBatches)
        .set({ status: 'discarded', discardedAt: now })
        .where(
          scoped(scope).where(
            stockImportBatches,
            and(eq(stockImportBatches.id, batch.id), eq(stockImportBatches.status, 'previewed')),
          ),
        )
        .returning();
      if (updated === undefined)
        throw new Error('stock import: the preview batch changed before discard');
      await this.audit.record(tx, {
        action: 'inventory.import.discarded',
        entityType: STOCK_IMPORT_AUDIT_ENTITY,
        entityId: batch.id,
        after: { kind: batch.kind, fileName: batch.fileName, status: 'discarded' },
      });
      return this.toDetail(tx, updated, principal);
    });
  }

  async get(batchId: string): Promise<StockImportDetail> {
    const { scope, actor, principal } = this.caller.current();
    const detail = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [batch] = await tx
          .select()
          .from(stockImportBatches)
          .where(scoped(scope).where(stockImportBatches, eq(stockImportBatches.id, batchId)));
        if (batch === undefined) return undefined;
        this.assertMay(batch.kind);
        return this.toDetail(tx, batch, principal);
      },
      READ_ONLY,
    );
    if (detail === undefined) throw batchNotFound();
    return detail;
  }

  /** The newest batches of the acting entity, limited to kinds this staff member can import. */
  async list(query: ListStockImportsQuery): Promise<StockImportBatch[]> {
    const { scope, actor, principal } = this.caller.current();
    this.assertStaff(principal);
    const kinds = (query.kind?.length ? query.kind : STOCK_IMPORT_KINDS).filter((kind) =>
      this.mayList(kind),
    );
    if (kinds.length === 0) return [];
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select({ batch: stockImportBatches, displayName: users.displayName, email: users.email })
          .from(stockImportBatches)
          .leftJoin(
            users,
            and(
              eq(users.tenantId, stockImportBatches.tenantId),
              eq(users.id, stockImportBatches.createdBy),
            ),
          )
          .where(scoped(scope).where(stockImportBatches, inArray(stockImportBatches.kind, kinds)))
          .orderBy(desc(stockImportBatches.createdAt), desc(stockImportBatches.id))
          .limit(query.limit)
          .offset(query.offset);
        return rows.map(({ batch, displayName, email }) =>
          toBatch(batch, displayName ?? email ?? 'Unknown user'),
        );
      },
      READ_ONLY,
    );
  }

  private async itemLookups(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
  ): Promise<ItemLookups> {
    const unitRows = await tx
      .select({ id: salesUnits.id, code: salesUnits.code })
      .from(salesUnits)
      .where(eq(salesUnits.tenantId, scope.tenantId));
    const categoryRows = await tx
      .select({
        id: catalogCategories.id,
        code: catalogCategories.code,
        status: catalogCategories.status,
      })
      .from(catalogCategories)
      .where(eq(catalogCategories.tenantId, scope.tenantId));
    const itemRows = await tx
      .select({ code: sql<string>`lower(${catalogItems.code})` })
      .from(catalogItems)
      .where(eq(catalogItems.tenantId, scope.tenantId));
    return {
      units: new Map(unitRows.map((row) => [row.code.toLowerCase(), row.id])),
      categories: new Map(
        categoryRows.map((row) => [
          row.code.toLowerCase(),
          { id: row.id, active: row.status === 'active' },
        ]),
      ),
      existingCodes: new Set(itemRows.map((row) => row.code)),
      mayPrice: can(principal, 'catalogue.price.write').allowed,
      mayCost: can(principal, 'inventory.cost.read').allowed,
    };
  }

  private async openingLookups(
    tx: DbTransaction,
    scope: TxScope,
    warehouseId: string,
    records: readonly Record<string, string>[],
  ): Promise<OpeningLookups> {
    const itemCodes = [
      ...new Set(
        records
          .map((record) => record.item_code?.trim().toLowerCase())
          .filter((code): code is string => Boolean(code)),
      ),
    ];
    const serialNos = [
      ...new Set(
        records
          .map((record) => record.serial_no?.trim().toLowerCase())
          .filter((serial): serial is string => Boolean(serial)),
      ),
    ];
    const itemRows = itemCodes.length
      ? await tx
          .select({
            id: catalogItems.id,
            code: sql<string>`lower(${catalogItems.code})`,
            itemType: catalogItems.itemType,
            tracking: catalogItems.tracking,
            status: catalogItems.status,
          })
          .from(catalogItems)
          .where(
            and(
              eq(catalogItems.tenantId, scope.tenantId),
              inArray(sql<string>`lower(${catalogItems.code})`, itemCodes),
            ),
          )
      : [];
    const locationRows = await tx
      .select({
        id: warehouseLocations.id,
        code: sql<string>`lower(${warehouseLocations.code})`,
        kind: warehouseLocations.kind,
        status: warehouseLocations.status,
      })
      .from(warehouseLocations)
      .where(
        scoped(scope).where(warehouseLocations, eq(warehouseLocations.warehouseId, warehouseId)),
      );
    const itemIds = itemRows.map((item) => item.id);
    const serialRows =
      itemIds.length > 0 && serialNos.length > 0
        ? await tx
            .select({
              itemId: stockSerials.itemId,
              serialNo: sql<string>`lower(${stockSerials.serialNo})`,
            })
            .from(stockSerials)
            .where(
              and(
                scoped(scope).where(stockSerials, inArray(stockSerials.itemId, itemIds)),
                inArray(sql<string>`lower(${stockSerials.serialNo})`, serialNos),
                notInArray(stockSerials.status, ['removed', 'returned_to_vendor']),
              ),
            )
        : [];
    return {
      items: new Map(
        itemRows.map((item) => [
          item.code,
          {
            id: item.id,
            itemType: item.itemType,
            tracking: item.tracking,
            active: item.status === 'active',
          },
        ]),
      ),
      locations: new Map(
        locationRows.map((location) => [
          location.code,
          {
            id: location.id,
            kind: location.kind,
            active: location.status === 'active',
          },
        ]),
      ),
      liveSerials: new Set(serialRows.map((serial) => `${serial.itemId}:${serial.serialNo}`)),
    };
  }

  private async toDetail(
    tx: DbTransaction,
    row: BatchRow,
    principal: Principal,
  ): Promise<StockImportDetail> {
    const [creator] = await tx
      .select({ displayName: users.displayName, email: users.email })
      .from(users)
      .where(and(eq(users.tenantId, row.tenantId), eq(users.id, row.createdBy)))
      .limit(1);
    const showCost = can(principal, 'inventory.cost.read').allowed;
    const rows = RowsSchema.parse(row.rows).map((importRow): StockImportRow => {
      if (showCost) return importRow;
      const values = { ...importRow.values };
      delete values.unit_value_npr;
      delete values.standard_cost;
      return { ...importRow, values };
    });
    return { ...toBatch(row, creator?.displayName ?? creator?.email ?? 'Unknown user'), rows };
  }
}
