// Picking the leave year a Leave page shows (P7 unit H11). Pure: no I/O.
import type { LeaveYearDto } from '@bos/contracts';
import { z } from 'zod';

/** `value` when it is a record id (the API answers 400 to anything else), else undefined. */
export function idParam(value: string | undefined): string | undefined {
  return z.guid().safeParse(value).success ? value : undefined;
}

/** The chosen year, else the year holding today, else the newest. '' when there is no year. */
export function defaultYearId(
  years: readonly LeaveYearDto[],
  chosen: string | undefined,
  today: string,
): string {
  if (chosen !== undefined && years.some((y) => y.id === chosen)) return chosen;
  const current = years.find((y) => y.startDate <= today && today <= y.endDate);
  return current?.id ?? years[0]?.id ?? '';
}
