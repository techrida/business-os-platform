// Work calendar (P7 unit H09; US-509): weekend rules, holidays by BS year, publishing, and working-day counts.
import { z } from 'zod';

import {
  IsoWeekdaySchema,
  LeaveDayPartSchema,
  PeopleExpectedVersionSchema,
  PeopleQuantitySchema,
  peopleDate,
  peopleDateTime,
  peopleId,
} from './common.js';

export const HOLIDAY_KINDS = ['public', 'company'] as const;
export const HolidayKindSchema = z.enum(HOLIDAY_KINDS);
export type HolidayKind = z.infer<typeof HolidayKindSchema>;

export const HOLIDAY_AUDIENCES = ['all', 'female', 'male'] as const;
export const HolidayAudienceSchema = z.enum(HOLIDAY_AUDIENCES);
export type HolidayAudience = z.infer<typeof HolidayAudienceSchema>;

export const HOLIDAY_YEAR_STATUSES = ['draft', 'published'] as const;
export const HolidayYearStatusSchema = z.enum(HOLIDAY_YEAR_STATUSES);
export type HolidayYearStatus = z.infer<typeof HolidayYearStatusSchema>;

export const CALENDAR_DAY_KINDS = ['workday', 'half_day', 'weekend', 'holiday'] as const;
export const CalendarDayKindSchema = z.enum(CALENDAR_DAY_KINDS);
export type CalendarDayKind = z.infer<typeof CalendarDayKindSchema>;

/** The BS years the calendar accepts (the converter's range, packages/locale/src/dates.ts). */
export const BS_CALENDAR_FIRST_YEAR = 2000;
export const BS_CALENDAR_LAST_YEAR = 2090;
/** The longest range one days or working-days call may ask for. */
export const CALENDAR_MAX_RANGE_DAYS = 400;

export const BsYearSchema = z.coerce
  .number()
  .int()
  .min(BS_CALENDAR_FIRST_YEAR)
  .max(BS_CALENDAR_LAST_YEAR);

export const CalendarRangeQuerySchema = z.strictObject({ from: peopleDate, to: peopleDate });
export type CalendarRangeQuery = z.infer<typeof CalendarRangeQuerySchema>;

export const CalendarDayDtoSchema = z.strictObject({
  date: peopleDate,
  bs: z.string(),
  kind: CalendarDayKindSchema,
  holidayName: z.string().nullable(),
  published: z.boolean(),
});
export type CalendarDayDto = z.infer<typeof CalendarDayDtoSchema>;

export const WorkingDaysQuerySchema = z.strictObject({
  from: peopleDate,
  to: peopleDate,
  employeeId: peopleId.optional(),
  fromPart: LeaveDayPartSchema.optional(),
  toPart: LeaveDayPartSchema.optional(),
});
export type WorkingDaysQuery = z.infer<typeof WorkingDaysQuerySchema>;

export const WorkingDaysDtoSchema = z.strictObject({
  days: PeopleQuantitySchema,
  skipped: z.array(
    z.strictObject({ date: peopleDate, kind: CalendarDayKindSchema, name: z.string().nullable() }),
  ),
  unpublishedBsYears: z.array(z.number().int()),
});
export type WorkingDaysDto = z.infer<typeof WorkingDaysDtoSchema>;

export const WeekendRuleDtoSchema = z.strictObject({
  id: peopleId,
  calendarId: peopleId,
  effectiveFrom: peopleDate,
  effectiveTo: peopleDate.nullable(),
  weekendDays: z.array(IsoWeekdaySchema),
  halfDays: z.array(IsoWeekdaySchema),
  confirmedAt: peopleDateTime.nullable(),
  createdBy: peopleId.nullable(),
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  confirmed: z.boolean(),
});
export type WeekendRuleDto = z.infer<typeof WeekendRuleDtoSchema>;

export const PutWeekendRuleBodySchema = z.strictObject({
  effectiveFrom: peopleDate,
  weekendDays: z.array(IsoWeekdaySchema),
  halfDays: z.array(IsoWeekdaySchema),
});
export type PutWeekendRuleBody = z.infer<typeof PutWeekendRuleBodySchema>;

export const HolidayYearQuerySchema = z.strictObject({ bsYear: BsYearSchema });
export type HolidayYearQuery = z.infer<typeof HolidayYearQuerySchema>;

export const CreateHolidayBodySchema = z.strictObject({
  holidayDate: peopleDate,
  name: z.string().trim().min(1).max(160),
  nameNp: z.string().trim().max(160).nullable().optional(),
  kind: HolidayKindSchema,
  audience: HolidayAudienceSchema,
  halfDay: z.boolean(),
});
export type CreateHolidayBody = z.infer<typeof CreateHolidayBodySchema>;

export const UpdateHolidayBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
  holiday: CreateHolidayBodySchema.partial(),
});
export type UpdateHolidayBody = z.infer<typeof UpdateHolidayBodySchema>;

/** Query of `DELETE /v1/work-calendar/holidays/:id`. */
export const DeleteHolidayQuerySchema = z.strictObject({
  expectedVersion: z.coerce.number().int().min(1),
});
export type DeleteHolidayQuery = z.infer<typeof DeleteHolidayQuerySchema>;

/** Body of `POST /v1/work-calendar/years/publish` (R-78: a year is not a record, so it is not a path parameter). */
export const PublishHolidayYearBodySchema = z.strictObject({ bsYear: BsYearSchema });
export type PublishHolidayYearBody = z.infer<typeof PublishHolidayYearBodySchema>;

export const HolidayDtoSchema = z.strictObject({
  id: peopleId,
  calendarId: peopleId,
  holidayDate: peopleDate,
  name: z.string(),
  nameNp: z.string().nullable(),
  kind: HolidayKindSchema,
  audience: HolidayAudienceSchema,
  halfDay: z.boolean(),
  bsYear: z.number().int(),
  createdBy: peopleId,
  version: z.number().int(),
  createdAt: peopleDateTime,
  updatedAt: peopleDateTime,
  bs: z.string(),
});
export type HolidayDto = z.infer<typeof HolidayDtoSchema>;

export const HolidayYearDtoSchema = z.strictObject({
  bsYear: z.number().int(),
  status: HolidayYearStatusSchema,
  revision: z.number().int(),
  publishedAt: peopleDateTime.nullable(),
  holidays: z.array(HolidayDtoSchema),
});
export type HolidayYearDto = z.infer<typeof HolidayYearDtoSchema>;
