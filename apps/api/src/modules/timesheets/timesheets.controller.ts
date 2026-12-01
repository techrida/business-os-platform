// HTTP routes of timesheets and cost rates (P5 unit U5; US-210, US-211, D-P5-03, D-P5-07, D-P5-11). Thin on
// purpose: parsing here (the contracts of projects/timesheets.ts, plus the cost-rate list query in timesheets.rules.ts), every
// rule in the services. Writes need an Idempotency-Key, except the bulk decision, whose per-request keys are derived
// from the request, its version and the decision. The route grant is the coarse gate; the services check the record
// (404 outside scope) and the cost grants.
import {
  BulkTimesheetDecisionBodySchema,
  CreateEmployeeCostRateBodySchema,
  CreateTimesheetEntryBodySchema,
  DeleteTimesheetEntryQuerySchema,
  EndEmployeeCostRateBodySchema,
  ListTimesheetEntriesQuerySchema,
  SubmitTimesheetEntriesBodySchema,
  UpdateTimesheetEntryBodySchema,
  UpdateWorkdaySettingsBodySchema,
  type BulkTimesheetDecisionResult,
  type EmployeeCostRateDto,
  type ProjectLabourRollupDto,
  type TimesheetEntryDto,
  type WorkdaySettingsDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../platform/authz/decorators';
import { setTotalCount } from '../../platform/list';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { CostRatesService } from './cost-rates.service';
import { TimesheetEntriesService } from './timesheet-entries.service';
import { ListCostRatesQuerySchema } from './timesheets.rules';

@Controller('v1/timesheets')
export class TimesheetsController {
  constructor(
    private readonly rates: CostRatesService,
    private readonly entries: TimesheetEntriesService,
  ) {}

  // ------------------------------------------------------------------------------------------- cost rates

  /** One person's rate card (`?userId=`). Finance, Management and the Founder only. */
  @Get('cost-rates')
  @Can('cost_rate.read')
  listRates(@Query() query: unknown): Promise<EmployeeCostRateDto[]> {
    return this.rates.list(parseOr400(ListCostRatesQuerySchema, query).userId);
  }

  /** 201 with the new row; the person's open earlier row ends the day before. 409 on an overlap. */
  @Post('cost-rates')
  @Can('cost_rate.write')
  createRate(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<EmployeeCostRateDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.rates.create(parseOr400(CreateEmployeeCostRateBodySchema, body), key);
  }

  /** Ends an open rate row today (Asia/Kathmandu). 409 when already ended or not yet started. */
  @Post('cost-rates/:id/end')
  @HttpCode(200)
  @Can('cost_rate.write')
  endRate(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<EmployeeCostRateDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    const { expectedVersion, reason } = parseOr400(EndEmployeeCostRateBodySchema, body);
    return this.rates.end(id, expectedVersion, reason, key);
  }

  // ------------------------------------------------------------------------------------------- settings

  /** The entity's workday hours (8.00 by default). */
  @Get('settings')
  @Can('timesheet.read')
  getSettings(): Promise<WorkdaySettingsDto> {
    return this.rates.getWorkday();
  }

  /** Sets the workday. Gated on cost_rate.write: authz.ts has no project-settings permission (see the service). */
  @Put('settings')
  @Can('cost_rate.write')
  updateSettings(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<WorkdaySettingsDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.rates.updateWorkday(parseOr400(UpdateWorkdaySettingsBodySchema, body), key);
  }

  // ------------------------------------------------------------------------------------------- entries

  /** Own entries, or with `who=all` every entry (timesheet.read at `all`). X-Total-Count is the match count. */
  @Get('entries')
  @Can('timesheet.read')
  async listEntries(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TimesheetEntryDto[]> {
    const { rows, total } = await this.entries.list(
      parseOr400(ListTimesheetEntriesQuerySchema, query),
    );
    setTotalCount(res, total);
    return rows;
  }

  @Get('entries/:id')
  @Can('timesheet.read')
  getEntry(@Param('id', ParseUUIDPipe) id: string): Promise<TimesheetEntryDto> {
    return this.entries.get(id);
  }

  /** 201 with the draft. 409 on a project not open for time, 403 when the caller is not on its team. */
  @Post('entries')
  @Can('timesheet.write')
  createEntry(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<TimesheetEntryDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.entries.create(parseOr400(CreateTimesheetEntryBodySchema, body), key);
  }

  /** Replaces a draft or returned entry. 409 once submitted or when expectedVersion is stale. */
  @Patch('entries/:id')
  @Can('timesheet.write')
  updateEntry(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<TimesheetEntryDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    const { expectedVersion, entry } = parseOr400(UpdateTimesheetEntryBodySchema, body);
    return this.entries.update(id, expectedVersion, entry, key);
  }

  /** 204. Only a draft or returned entry; 409 otherwise. `?expectedVersion=` is optional. */
  @Delete('entries/:id')
  @HttpCode(204)
  @Can('timesheet.write')
  async deleteEntry(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Query() query: unknown,
  ): Promise<void> {
    const key = requireIdempotencyKey(idempotencyKey);
    const { expectedVersion } = parseOr400(DeleteTimesheetEntryQuerySchema, query);
    await this.entries.remove(id, expectedVersion, key);
  }

  /** Submits entries for approval, all or none. 422 NO_ELIGIBLE_APPROVER when a route has nobody to decide. */
  @Post('entries/submit')
  @HttpCode(200)
  @Can('timesheet.submit')
  submitEntries(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<TimesheetEntryDto[]> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.entries.submit(parseOr400(SubmitTimesheetEntriesBodySchema, body).entries, key);
  }

  /**
   * Bulk approve, return or reject from the inbox: one outcome per approval request. Every internal user holds
   * timesheet.read; whether they may decide each request is the engine's check (approvers, SoD, stage order).
   */
  @Post('decisions')
  @HttpCode(200)
  @Can('timesheet.read')
  decide(@Body() body: unknown): Promise<BulkTimesheetDecisionResult> {
    return this.entries.decide(parseOr400(BulkTimesheetDecisionBodySchema, body));
  }

  // ------------------------------------------------------------------------------------------- rollup

  /** Hours for the project's PM; cost and budget too for project.cost.read. 403 for anyone else. */
  @Get('projects/:projectId/labour')
  @Can('project.read')
  rollup(@Param('projectId', ParseUUIDPipe) projectId: string): Promise<ProjectLabourRollupDto> {
    return this.entries.rollup(projectId);
  }
}
