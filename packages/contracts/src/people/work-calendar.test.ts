import { describe, expect, it } from 'vitest';

import { CreateHolidayBodySchema, HolidayYearDtoSchema, HolidayYearQuerySchema, WorkingDaysDtoSchema } from './work-calendar.js';

const body = { holidayDate: '2026-12-08', name: 'Test Holiday', kind: 'public', audience: 'all', halfDay: false };

describe('work calendar contracts', () => {
  it('the holiday body refuses an empty name, a bad kind and extra keys', () => {
    expect(CreateHolidayBodySchema.safeParse({ ...body, name: ' ' }).success).toBe(false);
    expect(CreateHolidayBodySchema.safeParse({ ...body, kind: 'festival' }).success).toBe(false);
    expect(CreateHolidayBodySchema.safeParse({ ...body, extra: true }).success).toBe(false);
    expect(CreateHolidayBodySchema.safeParse(body).success).toBe(true);
  });
  it('the BS year query reads a string and keeps to 2000 to 2090', () => {
    expect(HolidayYearQuerySchema.parse({ bsYear: '2083' })).toEqual({ bsYear: 2083 });
    expect(HolidayYearQuerySchema.safeParse({ bsYear: '1999' }).success).toBe(false);
    expect(HolidayYearQuerySchema.safeParse({ bsYear: '2091' }).success).toBe(false);
  });
});
