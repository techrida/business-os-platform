import { DrizzleQueryError } from 'drizzle-orm/errors';
import { describe, expect, it } from 'vitest';

import { DB_BUSY_RETRY_AFTER_SECONDS, dbBusyKindOf } from './busy';

const coded = (code: string) => Object.assign(new Error('x'), { code });

describe('dbBusyKindOf', () => {
  it.each(['57P03', '53300', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'])(
    'an unreachable database is busy: unreachable (%s)',
    (code) => {
      expect(dbBusyKindOf(coded(code))).toBe('unreachable');
      expect(dbBusyKindOf(new DrizzleQueryError('select 1', [], coded(code)))).toBe('unreachable');
    },
  );

  it.each(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'])(
    'a network error from another service is not busy (%s)',
    (code) => {
      // fetch() to ZITADEL fails as TypeError('fetch failed') with the socket error as its cause (R-85).
      expect(dbBusyKindOf(new TypeError('fetch failed', { cause: coded(code) }))).toBeUndefined();
    },
  );

  it("the pool's connect timeout is busy: unreachable, and waits 5 s", () => {
    const timeout = new Error('timeout exceeded when trying to connect');
    expect(dbBusyKindOf(timeout)).toBe('unreachable');
    expect(dbBusyKindOf(new Error('wrapped', { cause: timeout }))).toBe('unreachable');
    expect(DB_BUSY_RETRY_AFTER_SECONDS.unreachable).toBe(5);
  });

  it.each(['57P01', '08006', '08003', 'ECONNRESET'])(
    'a connection lost mid-transaction is not busy (%s)',
    (code) => {
      // The commit may have happened; "try again" could run a write twice.
      expect(dbBusyKindOf(coded(code))).toBeUndefined();
    },
  );
});
