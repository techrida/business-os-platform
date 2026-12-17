import {
  ListAttendanceDaysQuerySchema,
  RecalculateAttendanceBodySchema,
  type AttendanceDayDetailDto,
  type AttendanceDayDto,
  type RecalculateAttendanceResult,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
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
import { AttendanceDaysReadService } from './attendance-days-read.service';
import { AttendanceDaysService } from './attendance-days.service';

@Controller('v1/attendance')
export class AttendanceDaysController {
  constructor(
    private readonly read: AttendanceDaysReadService,
    private readonly days: AttendanceDaysService,
  ) {}

  @Get('days')
  @Can('attendance.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AttendanceDayDto[]> {
    const { items, total } = await this.read.list(parseOr400(ListAttendanceDaysQuerySchema, query));
    setTotalCount(res, total);
    return items;
  }

  @Get('days/:employeeId')
  @Can('attendance.read')
  detail(
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Query() query: unknown,
  ): Promise<AttendanceDayDetailDto> {
    return this.read.detail(employeeId, query);
  }

  @Post('recalculate')
  @HttpCode(200)
  @Can('attendance.config.manage')
  recalculate(@Body() body: unknown): Promise<RecalculateAttendanceResult> {
    return this.days.queueRange(parseOr400(RecalculateAttendanceBodySchema, body));
  }
}
