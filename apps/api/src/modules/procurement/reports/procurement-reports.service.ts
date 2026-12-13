// Supply's own procurement report routes (P7 unit S12): one page of a report with the total of all matches, the
// whole report as CSV, and the four Buying desk counts. Thin on purpose: the shape checks live here and with the
// contracts, every read in procurement-report.queries.ts, every format in procurement-report.rules.ts. Reads run in
// a READ_ONLY transaction, so a report never holds a write lock.
import {
  type BuyingDeskView,
  type ProcurementReportExportQuery,
  type ProcurementReportName,
  ProcurementReportNameSchema,
  type ProcurementReportQuery,
  type SupplyReportTable,
  SupplyReportTableSchema,
} from '@bos/contracts';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../../platform/db/tx';
import { PurchaseOrdersCaller } from '../orders/purchase-orders.caller';
import { readBuyingDesk, readProcurementReport } from './procurement-report.queries';
import {
  assertExportSize,
  reportCsv,
  reportMeta,
  type ReportFilter,
} from './procurement-report.rules';

const unknownReport = () =>
  new BadRequestException({ code: 'bad_request', message: 'Unknown report' });
const datesOutOfOrder = () =>
  new BadRequestException({
    code: 'bad_request',
    message: 'The start date must be on or before the end date.',
  });

@Injectable()
export class ProcurementReportsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PurchaseOrdersCaller,
  ) {}

  /** One page of `name`, with the count of every row that matches the same filters. */
  async table(
    name: string,
    query: ProcurementReportQuery,
  ): Promise<{ table: SupplyReportTable; total: number }> {
    const report = this.reportName(name);
    this.assertDates(query);
    const { scope, actor } = this.caller.current();
    const read = await withTx(
      this.db,
      scope,
      actor,
      (tx) =>
        readProcurementReport(tx, scope, report, query, {
          limit: query.limit,
          offset: query.offset,
        }),
      READ_ONLY,
    );
    const meta = reportMeta(report);
    return {
      table: SupplyReportTableSchema.parse({
        name: meta.name,
        title: meta.title,
        columns: meta.columns,
        rows: read.rows,
        totals: read.totals,
      }),
      total: read.total,
    };
  }

  /** Every row of `name`, as the CSV a spreadsheet opens. Above the cap it refuses instead of truncating. */
  async csv(
    name: string,
    query: ProcurementReportExportQuery,
  ): Promise<{ filename: string; body: string }> {
    const report = this.reportName(name);
    this.assertDates(query);
    const { scope, actor } = this.caller.current();
    const read = await withTx(
      this.db,
      scope,
      actor,
      (tx) => readProcurementReport(tx, scope, report, query, null),
      READ_ONLY,
    );
    assertExportSize(read.total);
    const meta = reportMeta(report);
    return { filename: `${meta.name}.csv`, body: reportCsv(meta.columns, read.rows) };
  }

  /** The four Buying desk counts, each within the caller's own purchase request scope. */
  buyingDesk(now = new Date()): Promise<BuyingDeskView> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      (tx) => readBuyingDesk(tx, scope, principal, now),
      READ_ONLY,
    );
  }

  private reportName(name: string): ProcurementReportName {
    const parsed = ProcurementReportNameSchema.safeParse(name);
    if (!parsed.success) throw unknownReport();
    return parsed.data;
  }

  private assertDates(query: Pick<ReportFilter, 'from' | 'to'>): void {
    if (query.from !== undefined && query.to !== undefined && query.from > query.to) {
      throw datesOutOfOrder();
    }
  }
}
