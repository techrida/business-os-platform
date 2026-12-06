// HTTP routes of the work calendar (P7 unit H09; US-509; plan names/people/api.md section 8). Thin on purpose: parsing
// here with the contracts of people/work-calendar.ts, every rule in the services. Reading needs calendar.read (every
// staff role); weekend rules, holidays and publishing need calendar.manage.
import type { CalendarDayDto, HolidayDto, HolidayYearDto, WeekendRuleDto, WorkingDaysDto } from '@bos/contracts';
import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';

import { Can } from '../../platform/authz/decorators';
import { HolidaysService } from './holidays.service';
import { WorkCalendarService } from './work-calendar.service';

@Controller('v1/work-calendar')
export class WorkCalendarController {
  constructor(
    private readonly calendar: WorkCalendarService,
    private readonly holidays: HolidaysService,
  ) {}

  @Get('days')
  @Can('calendar.read')
  days(@Query() _query: unknown): Promise<CalendarDayDto[]> {
    throw new Error('not implemented');
  }

  @Get('working-days')
  @Can('calendar.read')
  workingDays(@Query() _query: unknown): Promise<WorkingDaysDto> {
    throw new Error('not implemented');
  }

  @Get('weekend-rules')
  @Can('calendar.read')
  listWeekendRules(): Promise<WeekendRuleDto[]> {
    throw new Error('not implemented');
  }

  @Put('weekend-rules')
  @Can('calendar.manage')
  putWeekendRule(@Body() _body: unknown): Promise<WeekendRuleDto[]> {
    throw new Error('not implemented');
  }

  @Get('holidays')
  @Can('calendar.read')
  holidayYear(@Query() _query: unknown): Promise<HolidayYearDto> {
    throw new Error('not implemented');
  }

  @Post('holidays')
  @Can('calendar.manage')
  createHoliday(
    @Headers('idempotency-key') _idempotencyKey: string | undefined,
    @Body() _body: unknown,
  ): Promise<HolidayDto> {
    throw new Error('not implemented');
  }

  @Patch('holidays/:id')
  @Can('calendar.manage')
  updateHoliday(@Param('id', ParseUUIDPipe) _id: string, @Body() _body: unknown): Promise<HolidayDto> {
    throw new Error('not implemented');
  }

  @Delete('holidays/:id')
  @HttpCode(204)
  @Can('calendar.manage')
  deleteHoliday(@Param('id', ParseUUIDPipe) _id: string, @Query() _query: unknown): Promise<void> {
    throw new Error('not implemented');
  }

  @Post('years/:bsYear/publish')
  @HttpCode(200)
  @Can('calendar.manage')
  publishYear(@Param('bsYear') _bsYear: string): Promise<HolidayYearDto> {
    throw new Error('not implemented');
  }
}
