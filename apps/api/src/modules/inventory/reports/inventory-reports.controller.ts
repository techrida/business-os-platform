import {
  InventoryReportExportQuerySchema,
  InventoryReportQuerySchema,
  type InventoryReportExportQuery,
  type InventoryReportQuery,
  type StoreDeskView,
  type SupplyReportTable,
} from '@bos/contracts';
import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { type HeaderTarget, setTotalCount } from '../../../platform/list';
import { parseOr400 } from '../../approvals/approvals.controller';
import { InventoryReportsService } from './inventory-reports.service';

@Controller('v1/inventory')
export class InventoryReportsController {
  constructor(private readonly reports: InventoryReportsService) {}

  @Get('reports/:name/export.csv')
  @Can('inventory.report.read')
  async exportCsv(
    @Param('name') name: string,
    @Query() query: unknown,
    @Res() res: Response,
  ): Promise<void> {
    const parsed = parseOr400(
      InventoryReportExportQuerySchema,
      query,
    ) as InventoryReportExportQuery;
    const result = await this.reports.csv(name, parsed);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(200).send(result.body);
  }

  @Get('reports/:name')
  @Can('inventory.report.read')
  async report(
    @Param('name') name: string,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: HeaderTarget,
  ): Promise<SupplyReportTable> {
    const parsed = parseOr400(InventoryReportQuerySchema, query) as InventoryReportQuery;
    const result = await this.reports.table(name, parsed);
    setTotalCount(res, result.total);
    return result.table;
  }

  @Get('store-desk')
  @Can('inventory.stock.read')
  storeDesk(): Promise<StoreDeskView> {
    return this.reports.storeDesk();
  }
}
