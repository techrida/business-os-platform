// The Drizzle and API contract check-in enums must stay in step. Run with:
//   pnpm --filter @bos/api exec vitest run src/modules/attendance/checkins/checkins.enums.test.ts
import { describe, expect, it } from 'vitest';

import {
  CHECKIN_DIRECTIONS as DB_CHECKIN_DIRECTIONS,
  CHECKIN_LOCATION_STATUSES as DB_CHECKIN_LOCATION_STATUSES,
  CHECKIN_PHOTO_STATUSES as DB_CHECKIN_PHOTO_STATUSES,
  CHECKIN_WORK_MODES as DB_CHECKIN_WORK_MODES,
} from '@bos/db';
import {
  CHECKIN_DIRECTIONS,
  CHECKIN_LOCATION_STATUSES,
  CHECKIN_PHOTO_STATUSES,
  CHECKIN_WORK_MODES,
} from '@bos/contracts';

describe('check-in enums', () => {
  it('R3 the db and contracts check-in arrays are equal', () => {
    expect(DB_CHECKIN_DIRECTIONS).toEqual(CHECKIN_DIRECTIONS);
    expect(DB_CHECKIN_LOCATION_STATUSES).toEqual(CHECKIN_LOCATION_STATUSES);
    expect(DB_CHECKIN_PHOTO_STATUSES).toEqual(CHECKIN_PHOTO_STATUSES);
    expect(DB_CHECKIN_WORK_MODES).toEqual(CHECKIN_WORK_MODES);
  });
});
