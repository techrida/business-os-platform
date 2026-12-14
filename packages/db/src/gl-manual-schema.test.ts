import { describe, expect, it } from 'vitest';

import {
  MANUAL_JOURNAL_KINDS as CONTRACT_MANUAL_JOURNAL_KINDS,
  MANUAL_JOURNAL_STATUSES as CONTRACT_MANUAL_JOURNAL_STATUSES,
} from '../../contracts/src/index.js';
import {
  MANUAL_JOURNAL_KINDS,
  MANUAL_JOURNAL_STATUSES,
} from './schema/gl-manual.js';

describe('manual journal schema enums', () => {
  it('keeps the database enum copies equal to the contracts package exports', () => {
    expect(MANUAL_JOURNAL_KINDS).toEqual(CONTRACT_MANUAL_JOURNAL_KINDS);
    expect(MANUAL_JOURNAL_STATUSES).toEqual(CONTRACT_MANUAL_JOURNAL_STATUSES);
  });
});
