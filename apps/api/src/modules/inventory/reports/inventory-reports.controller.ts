import type { StoreDeskView, SupplyReportTable } from '@bos/contracts';
import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { type HeaderTarget } from '../../../platform/list';
import { InventoryReportsService } from './inventory-reports.service';

@Controller('v1/inventory')
export class InventoryReportsController {
  constructor(private readonly reports: InventoryReportsService) {}

  @Get('reports/:name/export.csv')
  @Can('inventory.report.read')
  async exportCsv(
    @Param('name') _name: string,
    @Query() _query: unknown,
    @Res() _res: Response,
  ): Promise<void> {
    void this.reports;
    throw new Error('not implemented');
  }

  @Get('reports/:name')
  @Can('inventory.report.read')
  async report(
    @Param('name') _name: string,
    @Query() _query: unknown,
    @Res({ passthrough: true }) _res: HeaderTarget,
  ): Promise<SupplyReportTable> {
    void this.reports;
    throw new Error('not implemented');
  }

  @Get('store-desk')
  @Can('inventory.stock.read')
  storeDesk(): Promise<StoreDeskView> {
    void this.reports;
    throw new Error('not implemented');
  }
}
