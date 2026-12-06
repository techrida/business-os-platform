// HTTP routes of leave setup (P7 unit H11; plan names/people/api.md section 9): leave types and their rules, leave
// years and accrual runs. Thin on purpose: parsing here with the contracts of people/leave.ts, every rule in the
// services. Reading types and years needs leave.read; changing them needs leave.config.manage.
import { type LeaveAccrualRunDto, type LeaveTypeDto, type LeaveYearDto } from '@bos/contracts';
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';

import { Can } from '../../platform/authz/decorators';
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
    throw new Error('not implemented');
  }

  @Get('types/:id')
  @Can('leave.read')
  getType(@Param('id', ParseUUIDPipe) _id: string): Promise<LeaveTypeDto> {
    throw new Error('not implemented');
  }

  @Post('types')
  @Can('leave.config.manage')
  createType(@Body() _body: unknown): Promise<LeaveTypeDto> {
    throw new Error('not implemented');
  }

  @Patch('types/:id')
  @Can('leave.config.manage')
  updateType(
    @Param('id', ParseUUIDPipe) _id: string,
    @Body() _body: unknown,
  ): Promise<LeaveTypeDto> {
    throw new Error('not implemented');
  }

  @Post('types/:id/policies')
  @Can('leave.config.manage')
  addPolicy(
    @Param('id', ParseUUIDPipe) _id: string,
    @Body() _body: unknown,
  ): Promise<LeaveTypeDto> {
    throw new Error('not implemented');
  }

  @Post('types/:id/policies/:policyId/confirm')
  @HttpCode(200)
  @Can('leave.config.manage')
  confirmPolicy(
    @Param('id', ParseUUIDPipe) _id: string,
    @Param('policyId', ParseUUIDPipe) _policyId: string,
    @Body() _body: unknown,
  ): Promise<LeaveTypeDto> {
    throw new Error('not implemented');
  }

  @Post('types/:id/activate')
  @HttpCode(200)
  @Can('leave.config.manage')
  activate(@Param('id', ParseUUIDPipe) _id: string, @Body() _body: unknown): Promise<LeaveTypeDto> {
    throw new Error('not implemented');
  }

  @Post('types/:id/retire')
  @HttpCode(200)
  @Can('leave.config.manage')
  retire(@Param('id', ParseUUIDPipe) _id: string, @Body() _body: unknown): Promise<LeaveTypeDto> {
    throw new Error('not implemented');
  }

  @Get('years')
  @Can('leave.read')
  listYears(): Promise<LeaveYearDto[]> {
    throw new Error('not implemented');
  }

  @Post('years')
  @Can('leave.config.manage')
  createYear(@Body() _body: unknown): Promise<LeaveYearDto> {
    throw new Error('not implemented');
  }

  @Post('years/:id/close')
  @HttpCode(200)
  @Can('leave.config.manage')
  closeYear(
    @Param('id', ParseUUIDPipe) _id: string,
    @Body() _body: unknown,
  ): Promise<LeaveYearDto> {
    throw new Error('not implemented');
  }

  @Get('accrual-runs')
  @Can('leave.config.manage')
  listRuns(): Promise<LeaveAccrualRunDto[]> {
    throw new Error('not implemented');
  }

  @Post('accrual-runs')
  @Can('leave.config.manage')
  run(@Body() _body: unknown): Promise<LeaveAccrualRunDto> {
    throw new Error('not implemented');
  }
}
