// HTTP routes of the procurement reports and the Buying desk (P7 unit S12). Thin on purpose: parsing here, every
// read in ProcurementReportsService. The export route is declared before `reports/:name`, because Express matches
// the more specific path only first. It writes the CSV itself (not passthrough), so a thrown error still reaches
// the error filter before any byte of the body is sent.
import {
  type BuyingDeskView,
  ProcurementReportExportQuerySchema,
  ProcurementReportQuerySchema,
  type SupplyReportTable,
} from '@bos/contracts';
import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { type HeaderTarget, setTotalCount } from '../../../platform/list';
import { parseOr400 } from '../../approvals/approvals.controller';
import { ProcurementReportsService } from './procurement-reports.service';

@Controller('v1/procurement')
export class ProcurementReportsController {
  constructor(private readonly reports: ProcurementReportsService) {}

  /** 200 `text/csv` with every matching row; 400 unknown report, bad filters or more than 10,000 rows. */
  @Get('reports/:name/export.csv')
  @Can('procurement.report.read')
  async exportCsv(
    @Param('name') name: string,
    @Query() query: unknown,
    @Res() res: Response,
  ): Promise<void> {
    const { filename, body } = await this.reports.csv(
      name,
      parseOr400(ProcurementReportExportQuerySchema, query),
    );
    res
      .status(200)
      .set({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      .send(body);
  }

  /** 200 with one page of the report; X-Total-Count is the number of all matches. 400 unknown report or filters. */
  @Get('reports/:name')
  @Can('procurement.report.read')
  async report(
    @Param('name') name: string,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: HeaderTarget,
  ): Promise<SupplyReportTable> {
    const { table, total } = await this.reports.table(
      name,
      parseOr400(ProcurementReportQuerySchema, query),
    );
    setTotalCount(res, total);
    return table;
  }

  /** 200 with the four counts of the caller's own purchase request scope. 403 without procurement.pr.read. */
  @Get('buying-desk')
  @Can('procurement.pr.read')
  buyingDesk(): Promise<BuyingDeskView> {
    return this.reports.buyingDesk();
  }
}
