import { describe, expect, it } from 'vitest';

import {
  defaultStatementPeriod,
  PortalStatementStatusSchema,
  STATEMENT_MAX_DAYS,
  StatementQuerySchema,
  statementSpanDays,
} from './statement.js';

describe('StatementQuerySchema', () => {
  it('accepts a period up to 366 days and refuses the rest', () => {
    expect(STATEMENT_MAX_DAYS).toBe(366);
    expect(StatementQuerySchema.safeParse({ from: '2026-01-01', to: '2027-01-01' }).success).toBe(
      true,
    );
    expect(StatementQuerySchema.safeParse({ from: '2026-01-01', to: '2027-01-02' }).success).toBe(
      false,
    );
    expect(StatementQuerySchema.safeParse({ from: '2026-02-01', to: '2026-01-31' }).success).toBe(
      false,
    );
    expect(StatementQuerySchema.safeParse({ from: '2026-01-01' }).success).toBe(false);
    expect(
      StatementQuerySchema.safeParse({ from: '2026-01-01', to: '2026-03-01', customer: 'x' })
        .success,
    ).toBe(false);
    expect(statementSpanDays('2026-01-01', '2026-01-01')).toBe(1);
  });
});

describe('defaultStatementPeriod', () => {
  it('starts both screens with the 90 days that end today', () => {
    expect(defaultStatementPeriod('2026-12-05')).toEqual({
      from: '2026-09-07',
      to: '2026-12-05',
    });
    expect(PortalStatementStatusSchema.safeParse({ enabled: 'yes' }).success).toBe(false);
    expect(PortalStatementStatusSchema.safeParse({ enabled: true }).success).toBe(true);
  });
});
