// HTTP routes of salary structures and protected salaries (P7 unit F29), under /v1/payroll. Thin: parsing here,
// every rule and the read check in the services; @Can holds the route permission and the service asserts read too.
import {
  ChangeEmployeeSalaryBodySchema,
  PayrollEmployeeListQuerySchema,
  SaveSalaryStructureBodySchema,
  type EmployeeSalaryDto,
  type EmployeeSalaryHistoryDto,
  type PayrollEmployeeRowDto,
  type SalaryStructureDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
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

import { Can } from '../../../platform/authz/decorators';
import { setTotalCount } from '../../../platform/list/total-count';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { EmployeeSalariesService } from './employee-salaries.service';
import { SalaryStructuresService } from './salary-structures.service';

@Controller('v1/payroll')
export class PayrollSalariesController {
  constructor(
    private readonly structures: SalaryStructuresService,
    private readonly salaries: EmployeeSalariesService,
  ) {}

  @Get('structures')
  @Can('payroll.salary.read')
  listStructures(): Promise<SalaryStructureDto[]> {
    return this.structures.list();
  }

  @Post('structures')
  @HttpCode(201)
  @Can('payroll.salary.write')
  createStructure(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<SalaryStructureDto> {
    const body = parseOr400(SaveSalaryStructureBodySchema, raw);
    return this.structures.create(body, requireIdempotencyKey(key));
  }

  @Patch('structures/:id')
  @Can('payroll.salary.write')
  updateStructure(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<SalaryStructureDto> {
    const body = parseOr400(SaveSalaryStructureBodySchema, raw);
    return this.structures.update(id, body, requireIdempotencyKey(key));
  }

  @Get('employees')
  @Can('payroll.salary.read')
  async listEmployees(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PayrollEmployeeRowDto[]> {
    const query = parseOr400(PayrollEmployeeListQuerySchema, raw);
    const { rows, total } = await this.salaries.listEmployees(query);
    setTotalCount(res, total);
    return rows;
  }

  @Get('employees/:id/salary')
  @Can('payroll.salary.read')
  history(@Param('id', ParseUUIDPipe) id: string): Promise<EmployeeSalaryHistoryDto> {
    return this.salaries.history(id);
  }

  @Put('employees/:id/salary')
  @HttpCode(202)
  @Can('payroll.salary.write')
  changeSalary(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<EmployeeSalaryDto> {
    const body = parseOr400(ChangeEmployeeSalaryBodySchema, raw);
    return this.salaries.change(id, body, requireIdempotencyKey(key));
  }
}
