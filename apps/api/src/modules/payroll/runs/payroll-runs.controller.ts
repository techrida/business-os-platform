// HTTP routes of payroll runs (P7 unit F30), under /v1/payroll/runs. Thin: parsing here, every rule and the
// permission check in the service and @Can.
import {
  CreatePayrollRunBodySchema,
  PayrollRunListQuerySchema,
  PayslipPageQuerySchema,
  ReasonVersionBodySchema,
  VersionBodySchema,
  type CreatePayrollRunBody,
  type PayrollExceptionDto,
  type PayrollRunDetailDto,
  type PayrollRunDto,
  type PayslipDetailDto,
  type PayslipRowDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { setTotalCount } from '../../../platform/list/total-count';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { PayrollRunsService } from './payroll-runs.service';

@Controller('v1/payroll/runs')
export class PayrollRunsController {
  constructor(private readonly runs: PayrollRunsService) {}

  @Get()
  @Can('payroll.run.read')
  async list(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PayrollRunDto[]> {
    const query = parseOr400(PayrollRunListQuerySchema, raw);
    const { rows, total } = await this.runs.list(query);
    setTotalCount(res, total);
    return rows;
  }

  @Get(':id')
  @Can('payroll.run.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<PayrollRunDetailDto> {
    return this.runs.get(id);
  }

  @Post()
  @HttpCode(201)
  @Can('payroll.run.prepare')
  create(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<PayrollRunDetailDto> {
    const body: CreatePayrollRunBody = parseOr400(CreatePayrollRunBodySchema, raw);
    return this.runs.create(body, requireIdempotencyKey(key));
  }

  @Post(':id/calculate')
  @HttpCode(202)
  @Can('payroll.run.prepare')
  calculate(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<PayrollRunDetailDto> {
    const body = parseOr400(VersionBodySchema, raw);
    return this.runs.calculate(id, body, requireIdempotencyKey(key));
  }

  @Get(':id/exceptions')
  @Can('payroll.run.read')
  exceptions(@Param('id', ParseUUIDPipe) id: string): Promise<PayrollExceptionDto[]> {
    return this.runs.exceptions(id);
  }

  @Get(':id/payslips')
  @Can('payroll.run.read')
  async payslips(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PayslipRowDto[]> {
    const query = parseOr400(PayslipPageQuerySchema, raw);
    const { rows, total } = await this.runs.payslips(id, query);
    setTotalCount(res, total);
    return rows;
  }

  @Get(':id/payslips/:payslipId')
  @Can('payroll.run.read')
  payslip(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('payslipId', ParseUUIDPipe) payslipId: string,
  ): Promise<PayslipDetailDto> {
    return this.runs.payslip(id, payslipId);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @Can('payroll.run.prepare')
  submit(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<PayrollRunDetailDto> {
    const body = parseOr400(VersionBodySchema, raw);
    return this.runs.submit(id, body, requireIdempotencyKey(key));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Can('payroll.run.prepare')
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<PayrollRunDetailDto> {
    const body = parseOr400(ReasonVersionBodySchema, raw);
    return this.runs.cancel(id, body, requireIdempotencyKey(key));
  }

  @Post(':id/supersede')
  @HttpCode(200)
  @Can('payroll.run.prepare')
  supersede(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<PayrollRunDetailDto> {
    const body = parseOr400(ReasonVersionBodySchema, raw);
    return this.runs.supersede(id, body, requireIdempotencyKey(key));
  }
}
