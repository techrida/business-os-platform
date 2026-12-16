import { ListAttendanceExceptionsQuerySchema, type AttendanceExceptionDto } from '@bos/contracts';
import { Controller, Get, Query } from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { AttendanceExceptionsService } from './attendance-exceptions.service';

@Controller('v1/attendance/exceptions')
export class AttendanceExceptionsController {
  constructor(private readonly exceptions: AttendanceExceptionsService) {}

  @Get()
  @Can('attendance.raw.read')
  list(@Query() query: unknown): Promise<AttendanceExceptionDto[]> {
    return this.exceptions.list(parseOr400(ListAttendanceExceptionsQuerySchema, query));
  }
}
