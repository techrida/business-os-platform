import { describe, expect, it } from 'vitest';

import { DB_BUSY_RETRY_AFTER_SECONDS, dbBusyKindOf } from './busy';

const coded = (code: string) => Object.assign(new Error('x'), { code });

describe('dbBusyKindOf', () => {
  it.each(['57P03', '53300', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'])(
    'an unreachable database is busy: unreachable (%s)',
    (code) => {
      expect(dbBusyKindOf(coded(code))).toBe('unreachable');
      expect(dbBusyKindOf({ cause: coded(code) })).toBe('unreachable');
    },
  );
});
