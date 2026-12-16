import {
  ListAttendancePeriodsQuerySchema,
  PeopleVersionBodySchema,
  PeriodReopenRequestBodySchema,
  type AttendancePeriodDto,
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
} from '@nestjs/common';

import { AnyAuthenticated, Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { AttendancePeriodsAdminService } from './periods-admin.service';

@Controller('v1/attendance/periods')
export class AttendancePeriodsController {
  constructor(private readonly periods: AttendancePeriodsAdminService) {}

  @Get()
  @Can('attendance.read')
  list(@Query() query: unknown): Promise<AttendancePeriodDto[]> {
    return this.periods.list(parseOr400(ListAttendancePeriodsQuerySchema, query));
  }

  @Post('ensure')
  @HttpCode(200)
  @Can('attendance.read')
  ensure(@Body() body: unknown): Promise<AttendancePeriodDto[]> {
    return this.periods.ensure(parseOr400(ListAttendancePeriodsQuerySchema, body ?? {}));
  }

  @Post(':id/lock')
  @HttpCode(200)
  @Can('attendance.period.lock')
  lock(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<AttendancePeriodDto> {
    return this.periods.lock(id, parseOr400(PeopleVersionBodySchema, body));
  }

  @Post(':id/reopen-request')
  @HttpCode(200)
  @AnyAuthenticated()
  requestReopen(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ): Promise<AttendancePeriodDto> {
    const k = requireIdempotencyKey(key);
    return this.periods.requestReopen(id, parseOr400(PeriodReopenRequestBodySchema, body), k);
  }
}
