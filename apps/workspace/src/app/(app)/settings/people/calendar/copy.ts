// Screen text of Settings > People > Calendar and holidays (P7 unit H09).
import type { HolidayAudience, HolidayKind, HolidayYearStatus } from '@bos/contracts';

export const HOLIDAY_KIND_LABELS: Readonly<Record<HolidayKind, string>> = {
  public: 'Public',
  company: 'Company',
};
export const HOLIDAY_AUDIENCE_LABELS: Readonly<Record<HolidayAudience, string>> = {
  all: 'Everyone',
  female: 'Women',
  male: 'Men',
};
export const HOLIDAY_YEAR_STATUS_LABELS: Readonly<Record<HolidayYearStatus, string>> = {
  draft: 'Draft',
  published: 'Published',
};
export const HOLIDAY_EXISTS = 'There is already a holiday on this date for the same people.';
export const DATE_NOT_IN_MONTH = 'That day is not in the chosen BS month.';
export const UNCONFIRMED_TEXT = 'Default, please confirm';
export const WEEKEND_NOTE = 'A company choice, not a legal statement.';
