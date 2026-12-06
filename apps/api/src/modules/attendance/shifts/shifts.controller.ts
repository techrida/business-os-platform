// Routes of shifts and shift assignments (P7 unit H19). Thin: parse, call the service.
import {
  CreateShiftAssignmentBodySchema,
  CreateShiftBodySchema,
  ListShiftAssignmentsQuerySchema,
  UpdateShiftAssignmentBodySchema,
  UpdateShiftBodySchema,
  type ShiftAssignmentDto,
  type ShiftDto,
} from '@bos/contracts';
import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { ShiftAssignmentsService } from './shift-assignments.service';
import { ShiftsService } from './shifts.service';

@Controller('v1/attendance')
export class AttendanceShiftsController {
  constructor(
    private readonly shifts: ShiftsService,
    private readonly assignments: ShiftAssignmentsService,
  ) {}

  @Get('shifts')
  @Can('attendance.read')
  listShifts(): Promise<ShiftDto[]> {
    return this.shifts.list();
  }

  @Post('shifts')
  @Can('attendance.config.manage')
  createShift(@Body() body: unknown): Promise<ShiftDto> {
    return this.shifts.create(parseOr400(CreateShiftBodySchema, body));
  }

  @Patch('shifts/:id')
  @Can('attendance.config.manage')
  updateShift(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<ShiftDto> {
    return this.shifts.update(id, parseOr400(UpdateShiftBodySchema, body));
  }

  @Get('shift-assignments')
  @Can('attendance.config.manage')
  listAssignments(@Query() query: unknown): Promise<ShiftAssignmentDto[]> {
    return this.assignments.list(parseOr400(ListShiftAssignmentsQuerySchema, query));
  }

  @Post('shift-assignments')
  @Can('attendance.config.manage')
  createAssignment(@Body() body: unknown): Promise<ShiftAssignmentDto> {
    return this.assignments.create(parseOr400(CreateShiftAssignmentBodySchema, body));
  }

  @Patch('shift-assignments/:id')
  @Can('attendance.config.manage')
  updateAssignment(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<ShiftAssignmentDto> {
    return this.assignments.update(id, parseOr400(UpdateShiftAssignmentBodySchema, body));
  }
}
