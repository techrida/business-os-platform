import {
  InventoryReportNameSchema,
  StoreDeskViewSchema,
  SupplyReportTableSchema,
  type InventoryReportName,
  type InventoryReportExportQuery,
  type InventoryReportQuery,
  type StoreDeskView,
  type SupplyReportTable,
} from '@bos/contracts';
import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';

import { kathmanduDateString } from '@bos/locale';
import { can } from '../../../platform/authz/can';
import { DB, type Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../../platform/db/tx';
import { DeliveryGate } from '../../sales-orders/delivery-gate';
import { InventoryReportsCaller } from './inventory-reports.caller';
import {
  INVENTORY_EXPORT_MAX_ROWS,
  assertExportSize,
  onlyVisible,
  reportCsv,
  reportMeta,
  visibleColumns,
} from './inventory-report.rules';
import { readInventoryReport, readStoreDeskCounts } from './inventory-report.queries';

export const INVENTORY_REPORTS_CLOCK = Symbol('INVENTORY_REPORTS_CLOCK');

@Injectable()
export class InventoryReportsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: InventoryReportsCaller,
    private readonly gate: DeliveryGate,
    @Optional()
    @Inject(INVENTORY_REPORTS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async table(
    name: string,
    query: Partial<InventoryReportQuery>,
  ): Promise<{ table: SupplyReportTable; total: number }> {
    const parsedName = this.parseName(name);
    const { scope, actor, principal } = this.caller.current();
    const today = kathmanduDateString(this.clock());
    this.assertDates(parsedName, query, today);
    const result = await withTx(
      this.db,
      scope,
      actor,
      (tx) =>
        readInventoryReport(
          tx,
          scope,
          parsedName,
          query,
          { limit: query.limit ?? 25, offset: query.offset ?? 0 },
          today,
        ),
      READ_ONLY,
    );
    const meta = reportMeta(parsedName);
    const columns = visibleColumns(meta, can(principal, 'inventory.cost.read').allowed);
    const visibleKeys = new Set(columns.map((column) => column.key));
    const totals = result.totals
      ? Object.fromEntries(Object.entries(result.totals).filter(([key]) => visibleKeys.has(key)))
      : null;
    return {
      table: SupplyReportTableSchema.parse({
        name: meta.name,
        title: meta.title,
        columns,
        rows: onlyVisible(result.rows, columns),
        totals: totals && Object.keys(totals).length ? totals : null,
      }),
      total: result.total,
    };
  }

  async csv(
    name: string,
    query: InventoryReportExportQuery,
  ): Promise<{ filename: string; body: string }> {
    const parsedName = this.parseName(name);
    const { scope, actor, principal } = this.caller.current();
    const today = kathmanduDateString(this.clock());
    this.assertDates(parsedName, query, today);
    const result = await withTx(
      this.db,
      scope,
      actor,
      (tx) => readInventoryReport(tx, scope, parsedName, query, null, today),
      READ_ONLY,
    );
    assertExportSize(result.total, INVENTORY_EXPORT_MAX_ROWS);
    const meta = reportMeta(parsedName);
    const columns = visibleColumns(meta, can(principal, 'inventory.cost.read').allowed);
    return { filename: `${meta.name}.csv`, body: reportCsv(columns, result.rows) };
  }

  async storeDesk(): Promise<StoreDeskView> {
    const { scope, actor } = this.caller.current();
    const today = kathmanduDateString(this.clock());
    const counts = await withTx(
      this.db,
      scope,
      actor,
      (tx) => readStoreDeskCounts(tx, scope, today),
      READ_ONLY,
    );
    const held = await Promise.all(
      counts.reservedSalesOrders.map(async (entry) => {
        try {
          return (await this.gate.status(scope, entry.salesOrderId)).held ? entry.orders : 0;
        } catch {
          return 0;
        }
      }),
    );
    return StoreDeskViewSchema.parse({
      receiptsToConfirm: counts.receiptsToConfirm,
      deliveriesToDispatchToday: counts.deliveriesToDispatchToday,
      deliveriesHeld: held.reduce((sum, value) => sum + value, 0),
      itemsBelowReorder: counts.itemsBelowReorder,
      countsDue: counts.countsDue,
    });
  }

  private parseName(name: string): InventoryReportName {
    const parsed = InventoryReportNameSchema.safeParse(name);
    if (!parsed.success) {
      throw new BadRequestException({ code: 'bad_request', message: 'Unknown report' });
    }
    return parsed.data;
  }

  private assertDates(
    name: InventoryReportName,
    query: InventoryReportQuery | InventoryReportExportQuery,
    today: string,
  ): void {
    if (query.from && query.to && query.from > query.to) {
      throw new BadRequestException({
        code: 'bad_request',
        message: 'The start date must be on or before the end date.',
      });
    }
    if (name === 'valuation' && query.asOf && query.asOf > today) {
      throw new BadRequestException({
        code: 'bad_request',
        message: 'The as-of date cannot be in the future.',
      });
    }
  }
}
