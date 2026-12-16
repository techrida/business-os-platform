import {
  LEAVE_DAY_PARTS as CONTRACT_PARTS,
  LEAVE_REQUEST_STATUSES as CONTRACT_STATUSES,
} from '@bos/contracts';
import { LEAVE_DAY_PARTS as DB_PARTS, LEAVE_REQUEST_STATUSES as DB_STATUSES } from '@bos/db';
import { describe, expect, it } from 'vitest';

describe('leave request enums', () => {
  it('R1 the db and contracts leave request arrays are equal', () => {
    expect(DB_STATUSES).toEqual(CONTRACT_STATUSES);
    expect(DB_PARTS).toEqual(CONTRACT_PARTS);
  });
});
