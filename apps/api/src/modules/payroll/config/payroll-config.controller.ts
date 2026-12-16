// HTTP routes of payroll setup (P7 F28): components, versions, band tables and a dry-run test calculation. Thin:
// parsing here, the rules in the services.
import {
  CreateComponentVersionBodySchema,
  CreatePayrollComponentBodySchema,
  PayrollTableListQuerySchema,
  SavePayrollTableBodySchema,
  TestCalculationBodySchema,
  UpdatePayrollComponentBodySchema,
  type PayrollComponentDto,
  type PayrollTableDto,
  type TestCalculationDto,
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
} from '@nestjs/common';

import { AnyAuthenticated } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { PayrollComponentsService } from './payroll-components.service';
import { PayrollTablesService } from './payroll-tables.service';
import { PayrollTestCalculationService } from './payroll-test-calculation.service';

@Controller('v1/payroll')
export class PayrollConfigController {
  constructor(
    private readonly components: PayrollComponentsService,
    private readonly tables: PayrollTablesService,
    private readonly calculation: PayrollTestCalculationService,
  ) {}

  @Get('components')
  @AnyAuthenticated()
  listComponents(): Promise<PayrollComponentDto[]> {
    this.components.assertReader();
    return this.components.list();
  }

  @Post('components')
  @HttpCode(201)
  @AnyAuthenticated()
  createComponent(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<PayrollComponentDto> {
    this.components.assertWriter();
    const body = parseOr400(CreatePayrollComponentBodySchema, raw);
    return this.components.create(body, requireIdempotencyKey(key));
  }

  @Patch('components/:id')
  @AnyAuthenticated()
  updateComponent(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<PayrollComponentDto> {
    this.components.assertWriter();
    const body = parseOr400(UpdatePayrollComponentBodySchema, raw);
    return this.components.update(id, body, requireIdempotencyKey(key));
  }

  @Post('components/:id/versions')
  @HttpCode(201)
  @AnyAuthenticated()
  addVersion(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<PayrollComponentDto> {
    this.components.assertWriter();
    const body = parseOr400(CreateComponentVersionBodySchema, raw);
    return this.components.addVersion(id, body, requireIdempotencyKey(key));
  }

  @Post('test-calculation')
  @HttpCode(200)
  @AnyAuthenticated()
  testCalculation(@Body() raw: unknown): Promise<TestCalculationDto> {
    this.calculation.assertWriter();
    const body = parseOr400(TestCalculationBodySchema, raw);
    return this.calculation.calculate(body);
  }

  @Get('tables')
  @AnyAuthenticated()
  listTables(@Query() raw: unknown): Promise<PayrollTableDto[]> {
    this.tables.assertReader();
    const query = parseOr400(PayrollTableListQuerySchema, raw);
    return this.tables.list(query);
  }

  @Put('tables')
  @HttpCode(200)
  @AnyAuthenticated()
  saveTable(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<PayrollTableDto> {
    this.tables.assertWriter();
    const body = parseOr400(SavePayrollTableBodySchema, raw);
    return this.tables.save(body, requireIdempotencyKey(key));
  }
}
