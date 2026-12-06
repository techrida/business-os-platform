import { describe, expect, it } from 'vitest';

import {
  CreateHolidayBodySchema,
  HolidayYearDtoSchema,
  HolidayYearQuerySchema,
  WorkingDaysDtoSchema,
} from './work-calendar.js';

const body = {
  holidayDate: '2026-12-08',
  name: 'Test Holiday',
  kind: 'public',
  audience: 'all',
  halfDay: false,
};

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
  it('working days and a holiday year parse', () => {
    const counted = {
      days: '3.50',
      skipped: [{ date: '2026-12-08', kind: 'holiday', name: 'Test Holiday' }],
      unpublishedBsYears: [2083],
    };
    expect(WorkingDaysDtoSchema.safeParse(counted).success).toBe(true);
    expect(WorkingDaysDtoSchema.safeParse({ ...counted, days: '3.555' }).success).toBe(false);
    const holiday = {
      ...body,
      id: '00000000-0000-4000-8000-000000000001',
      calendarId: '00000000-0000-4000-8000-000000000002',
      nameNp: null,
      bsYear: 2083,
      createdBy: '00000000-0000-4000-8000-000000000003',
      version: 1,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      bs: '2083-08-22',
    };
    const year = {
      bsYear: 2083,
      status: 'draft',
      revision: 0,
      publishedAt: null,
      holidays: [holiday],
    };
    expect(HolidayYearDtoSchema.safeParse(year).success).toBe(true);
  });
});
