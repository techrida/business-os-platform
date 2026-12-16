// HTTP routes of the payroll-input register (P7 H23). Thin on purpose: parsing and permissions here, every rule in
// the services. List routes return a bare array; registers carry X-Total-Count.
import {
  BuildPayrollRegisterBodySchema,
  CreatePayrollManualInputBodySchema,
  ListPayrollManualInputsQuerySchema,
  ListPayrollRegistersQuerySchema,
  PeopleVersionBodySchema,
  RegisterReopenRequestBodySchema,
  UpdatePayrollManualInputBodySchema,
  WaivePayrollExceptionBodySchema,
  type BuildPayrollRegisterBody,
  type CreatePayrollManualInputBody,
  type ListPayrollManualInputsQuery,
  type ListPayrollRegistersQuery,
  type PayrollManualInputDto,
  type PayrollRegisterDetailDto,
  type PayrollRegisterDto,
  type RegisterReopenRequestBody,
  type UpdatePayrollManualInputBody,
  type WaivePayrollExceptionBody,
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
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';

import { Can } from '../../platform/authz/decorators';
import { setTotalCount } from '../../platform/list';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { PayrollManualInputsService } from './manual-inputs.service';
import { PayrollRegistersService } from './registers.service';

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

@Controller('v1/payroll-inputs')
export class PayrollInputsController {
  constructor(
    private readonly manual: PayrollManualInputsService,
    private readonly registers: PayrollRegistersService,
  ) {}

  @Get('manual')
  @Can('payroll_input.read')
  listManual(@Query() query: unknown): Promise<PayrollManualInputDto[]> {
    return this.manual.list(parseOr400(ListPayrollManualInputsQuerySchema, query));
  }

  @Post('manual')
  @HttpCode(201)
  @Can('payroll_input.prepare')
  createManual(@Body() body: unknown): Promise<PayrollManualInputDto> {
    return this.manual.create(parseOr400(CreatePayrollManualInputBodySchema, body));
  }

  @Patch('manual/:id')
  @Can('payroll_input.prepare')
  updateManual(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PayrollManualInputDto> {
    return this.manual.update(id, parseOr400(UpdatePayrollManualInputBodySchema, body));
  }

  @Post('manual/:id/approve')
  @HttpCode(200)
  @Can('payroll_input.manual.approve')
  approveManual(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PayrollManualInputDto> {
    return this.manual.approve(id, parseOr400(PeopleVersionBodySchema, body));
  }

  @Post('manual/:id/cancel')
  @HttpCode(200)
  @Can('payroll_input.prepare')
  cancelManual(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PayrollManualInputDto> {
    return this.manual.cancel(id, parseOr400(PeopleVersionBodySchema, body));
  }

  @Get('registers')
  @Can('payroll_input.read')
  async listRegisters(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PayrollRegisterDto[]> {
    const { items, total } = await this.registers.list(
      parseOr400(ListPayrollRegistersQuerySchema, query),
    );
    setTotalCount(res, total);
    return items;
  }

  @Post('registers')
  @HttpCode(201)
  @Can('payroll_input.prepare')
  build(@Body() body: unknown): Promise<PayrollRegisterDetailDto> {
    return this.registers.build(parseOr400(BuildPayrollRegisterBodySchema, body));
  }

  @Get('registers/:id')
  @Can('payroll_input.read')
  detail(@Param('id', ParseUUIDPipe) id: string): Promise<PayrollRegisterDetailDto> {
    return this.registers.detail(id);
  }

  @Post('registers/:id/rebuild')
  @HttpCode(200)
  @Can('payroll_input.prepare')
  rebuild(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PayrollRegisterDetailDto> {
    return this.registers.rebuild(id, parseOr400(PeopleVersionBodySchema, body));
  }

  @Post('exceptions/:id/waive')
  @HttpCode(200)
  @Can('payroll_input.prepare')
  waive(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PayrollRegisterDetailDto> {
    return this.registers.waive(id, parseOr400(WaivePayrollExceptionBodySchema, body));
  }

  @Post('registers/:id/lock')
  @HttpCode(200)
  @Can('payroll_input.lock')
  lock(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PayrollRegisterDetailDto> {
    return this.registers.lock(id, parseOr400(PeopleVersionBodySchema, body));
  }

  @Post('registers/:id/reopen-request')
  @HttpCode(200)
  @Can('payroll_input.lock')
  requestReopen(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<PayrollRegisterDetailDto> {
    return this.registers.requestReopen(
      id,
      parseOr400(RegisterReopenRequestBodySchema, body),
      requireIdempotencyKey(idempotencyKey),
    );
  }
}
