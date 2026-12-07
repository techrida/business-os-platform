// R3: the db and contracts shift status arrays are equal (P7 unit H19, rule A14).
import { SHIFT_STATUSES as CONTRACT_STATUSES } from '@bos/contracts';
import { SHIFT_STATUSES as DB_STATUSES } from '@bos/db';
import { describe, expect, it } from 'vitest';

describe('shift enums', () => {
  it('R3 the db and contracts shift status arrays are equal', () => {
    expect([...DB_STATUSES]).toEqual([...CONTRACT_STATUSES]);
  });
});
