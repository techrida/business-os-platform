// HTTP routes of the work calendar (P7 unit H09; US-509; plan names/people/api.md section 8). Thin on purpose: parsing
// here with the contracts of people/work-calendar.ts, every rule in the services. Reading needs calendar.read (every
// staff role); weekend rules, holidays and publishing need calendar.manage.
import {
  CalendarRangeQuerySchema,
  CreateHolidayBodySchema,
  HolidayYearQuerySchema,
  PublishHolidayYearBodySchema,
  PutWeekendRuleBodySchema,
  WorkingDaysQuerySchema,
  type CalendarDayDto,
  type HolidayDto,
  type HolidayYearDto,
  type WeekendRuleDto,
  type WorkingDaysDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Delete,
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

import { Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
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
  days(@Query() query: unknown): Promise<CalendarDayDto[]> {
    return this.calendar.days(parseOr400(CalendarRangeQuerySchema, query));
  }

  @Get('working-days')
  @Can('calendar.read')
  workingDays(@Query() query: unknown): Promise<WorkingDaysDto> {
    return this.calendar.workingDays(parseOr400(WorkingDaysQuerySchema, query));
  }

  @Get('weekend-rules')
  @Can('calendar.read')
  listWeekendRules(): Promise<WeekendRuleDto[]> {
    return this.calendar.listWeekendRules();
  }

  @Put('weekend-rules')
  @Can('calendar.manage')
  putWeekendRule(@Body() body: unknown): Promise<WeekendRuleDto[]> {
    return this.calendar.putWeekendRule(parseOr400(PutWeekendRuleBodySchema, body));
  }

  @Get('holidays')
  @Can('calendar.read')
  holidayYear(@Query() query: unknown): Promise<HolidayYearDto> {
    return this.holidays.year(parseOr400(HolidayYearQuerySchema, query).bsYear);
  }

  @Post('holidays')
  @Can('calendar.manage')
  createHoliday(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<HolidayDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.holidays.create(parseOr400(CreateHolidayBodySchema, body), key);
  }

  /** The service reads the body after its tenant-scoped lookup, so another entity's id is 404 before a bad body is 400. */
  @Patch('holidays/:id')
  @Can('calendar.manage')
  updateHoliday(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<HolidayDto> {
    return this.holidays.update(id, body);
  }

  /** The service reads the query after its tenant-scoped lookup, so another entity's id is 404 before a bad query is 400. */
  @Delete('holidays/:id')
  @HttpCode(204)
  @Can('calendar.manage')
  deleteHoliday(@Param('id', ParseUUIDPipe) id: string, @Query() query: unknown): Promise<void> {
    return this.holidays.remove(id, query);
  }

  @Post('years/publish')
  @HttpCode(200)
  @Can('calendar.manage')
  publishYear(@Body() body: unknown): Promise<HolidayYearDto> {
    return this.holidays.publish(parseOr400(PublishHolidayYearBodySchema, body).bsYear);
  }
}
