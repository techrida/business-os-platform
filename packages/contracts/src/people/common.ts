// Shared building blocks of the People contracts (P7): ids, dates, times, quantities. Pure: no I/O.
import { z } from 'zod';

export const peopleId = z.guid().toLowerCase();
export const peopleDate = z.iso.date();
export const peopleDateTime = z.iso.datetime({ offset: true });
export const PeopleExpectedVersionSchema = z.number().int().min(1);
export const PeopleReasonSchema = z.string().trim().min(1).max(2000);
export const PeopleTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const PeopleQuantitySchema = z.string().regex(/^-?\d{1,8}(\.\d{1,2})?$/);
export const IsoWeekdaySchema = z.number().int().min(1).max(7);
/** BS year and month, for example '2082-04'. */
export const BsMonthKeySchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
/** Here, not in leave-requests.ts: H09 needs it before H12. */
export const LEAVE_DAY_PARTS = ['full', 'first_half', 'second_half'] as const;
export const LeaveDayPartSchema = z.enum(LEAVE_DAY_PARTS);
export const PeopleVersionBodySchema = z.strictObject({
  expectedVersion: PeopleExpectedVersionSchema,
});
/** `displayName` is `preferred_name` when set, else `legal_name`. */
export const EmployeeRefDtoSchema = z.strictObject({
  id: peopleId,
  employeeNo: z.string(),
  displayName: z.string(),
  userId: peopleId.nullable(),
});
export type EmployeeRefDto = z.infer<typeof EmployeeRefDtoSchema>;
