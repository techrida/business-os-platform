import * as contracts from '@bos/contracts';
import * as db from '@bos/db';
import { describe, expect, it } from 'vitest';

describe('performance review enums', () => {
  it('R3 the db and contracts review arrays are equal', () => {
    expect(db.PERFORMANCE_PART_KINDS).toEqual(contracts.PERFORMANCE_PART_KINDS);
    expect(db.PERFORMANCE_PART_STATUSES).toEqual(contracts.PERFORMANCE_PART_STATUSES);
    expect(db.PERFORMANCE_GOAL_STATUSES).toEqual(contracts.PERFORMANCE_GOAL_STATUSES);
  });
});
