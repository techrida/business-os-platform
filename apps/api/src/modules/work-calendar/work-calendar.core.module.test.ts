// R-50: the worker loads the calendar services through WorkCalendarCoreModule, so that module has no controller,
// and WorkCalendarModule adds only the HTTP controller on top of it.
import 'reflect-metadata';

import { describe, expect, it } from 'vitest';

import { HolidaysService } from './holidays.service';
import { WorkCalendarCaller } from './work-calendar.caller';
import { WorkCalendarController } from './work-calendar.controller';
import { WorkCalendarCoreModule } from './work-calendar.core.module';
import { WorkCalendarModule } from './work-calendar.module';
import { WorkCalendarService } from './work-calendar.service';

const metadata = (key: string, target: object): unknown[] | undefined =>
  Reflect.getMetadata(key, target) as unknown[] | undefined;

describe('WorkCalendarCoreModule', () => {
  it('the calendar services load without the controller', () => {
    expect(metadata('controllers', WorkCalendarCoreModule) ?? []).toEqual([]);
    expect(metadata('exports', WorkCalendarCoreModule)).toEqual(
      expect.arrayContaining([WorkCalendarCaller, WorkCalendarService, HolidaysService]),
    );
    expect(metadata('imports', WorkCalendarModule)).toContain(WorkCalendarCoreModule);
    expect(metadata('controllers', WorkCalendarModule)).toEqual([WorkCalendarController]);
  });
});
