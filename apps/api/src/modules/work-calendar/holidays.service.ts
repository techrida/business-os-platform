// Holidays of the default work calendar, entered per BS year, and the publish state of each year (P7 unit H09). A
// change to a published year adds one to its revision and runs the calendar's change listeners in the same
// transaction; a change to a draft year does neither.
import type { CreateHolidayBody, HolidayDto, HolidayYearDto, UpdateHolidayBody } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../platform/db/db.module';
import { WorkCalendarCaller } from './work-calendar.caller';
import { WorkCalendarService } from './work-calendar.service';

@Injectable()
export class HolidaysService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: WorkCalendarCaller,
    private readonly calendar: WorkCalendarService,
  ) {}

  year(_bsYear: number): Promise<HolidayYearDto> {
    throw new Error('not implemented');
  }

  create(_body: CreateHolidayBody, _idempotencyKey: string): Promise<HolidayDto> {
    throw new Error('not implemented');
  }

  update(_id: string, _body: UpdateHolidayBody): Promise<HolidayDto> {
    throw new Error('not implemented');
  }

  remove(_id: string, _expectedVersion: number): Promise<void> {
    throw new Error('not implemented');
  }

  publish(_bsYear: number): Promise<HolidayYearDto> {
    throw new Error('not implemented');
  }
}
