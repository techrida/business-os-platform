import type { LeaveTeamCalendarDto } from '@bos/contracts';
import { LeaveTeamCalendarQuerySchema } from '@bos/contracts';
import { Controller, Get, Query } from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { LeaveTeamCalendarService } from './team-calendar.service';

@Controller('v1/leave/team-calendar')
export class LeaveTeamCalendarController {
  constructor(private readonly service: LeaveTeamCalendarService) {}

  @Get()
  @Can('leave.read')
  month(@Query() query: unknown): Promise<LeaveTeamCalendarDto> {
    return this.service.month(parseOr400(LeaveTeamCalendarQuerySchema, query));
  }
}
