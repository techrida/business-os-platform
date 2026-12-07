// HTTP routes of leave setup (P7 unit H11; plan names/people/api.md section 9): leave types and their rules, leave
// years and accrual runs. Thin on purpose: parsing here with the contracts of people/leave.ts, every rule in the
// services. Reading types and years needs leave.read; changing them needs leave.config.manage.
import {
  CreateLeavePolicyBodySchema,
  CreateLeaveTypeBodySchema,
  CreateLeaveYearBodySchema,
  PeopleVersionBodySchema,
  RunLeaveAccrualBodySchema,
  UpdateLeaveTypeBodySchema,
  type LeaveAccrualRunDto,
  type LeaveTypeDto,
  type LeaveYearDto,
} from '@bos/contracts';
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';

import { Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { LeaveAccrualService } from './leave-accrual.service';
import { LeaveConfigService } from './leave-config.service';
import { LeaveYearsService } from './leave-years.service';

@Controller('v1/leave')
export class LeaveConfigController {
  constructor(
    private readonly config: LeaveConfigService,
    private readonly years: LeaveYearsService,
    private readonly accrual: LeaveAccrualService,
  ) {}

  @Get('types')
  @Can('leave.read')
  listTypes(): Promise<LeaveTypeDto[]> {
    return this.config.listTypes();
  }

  @Get('types/:id')
  @Can('leave.read')
  getType(@Param('id', ParseUUIDPipe) id: string): Promise<LeaveTypeDto> {
    return this.config.getType(id);
  }

  @Post('types')
  @Can('leave.config.manage')
  createType(@Body() body: unknown): Promise<LeaveTypeDto> {
    return this.config.createType(parseOr400(CreateLeaveTypeBodySchema, body));
  }

  @Patch('types/:id')
  @Can('leave.config.manage')
  updateType(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<LeaveTypeDto> {
    return this.config.updateType(id, parseOr400(UpdateLeaveTypeBodySchema, body));
  }

  @Post('types/:id/policies')
  @Can('leave.config.manage')
  addPolicy(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<LeaveTypeDto> {
    return this.config.addPolicy(id, parseOr400(CreateLeavePolicyBodySchema, body));
  }

  @Post('types/:id/policies/:policyId/confirm')
  @HttpCode(200)
  @Can('leave.config.manage')
  confirmPolicy(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('policyId', ParseUUIDPipe) policyId: string,
    @Body() body: unknown,
  ): Promise<LeaveTypeDto> {
    return this.config.confirmPolicy(id, policyId, parseOr400(PeopleVersionBodySchema, body));
  }

  @Post('types/:id/activate')
  @HttpCode(200)
  @Can('leave.config.manage')
  activate(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<LeaveTypeDto> {
    return this.config.activate(id, parseOr400(PeopleVersionBodySchema, body));
  }

  @Post('types/:id/retire')
  @HttpCode(200)
  @Can('leave.config.manage')
  retire(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<LeaveTypeDto> {
    return this.config.retire(id, parseOr400(PeopleVersionBodySchema, body));
  }

  @Get('years')
  @Can('leave.read')
  listYears(): Promise<LeaveYearDto[]> {
    return this.years.list();
  }

  @Post('years')
  @Can('leave.config.manage')
  createYear(@Body() body: unknown): Promise<LeaveYearDto> {
    return this.years.create(parseOr400(CreateLeaveYearBodySchema, body));
  }

  @Post('years/:id/close')
  @HttpCode(200)
  @Can('leave.config.manage')
  closeYear(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<LeaveYearDto> {
    return this.years.close(id, parseOr400(PeopleVersionBodySchema, body));
  }

  @Get('accrual-runs')
  @Can('leave.config.manage')
  listRuns(): Promise<LeaveAccrualRunDto[]> {
    return this.accrual.list();
  }

  @Post('accrual-runs')
  @Can('leave.config.manage')
  run(@Body() body: unknown): Promise<LeaveAccrualRunDto> {
    return this.accrual.run(parseOr400(RunLeaveAccrualBodySchema, body));
  }
}
