import { describe, expect, it } from 'vitest';
import {
  defaultStatementPeriod,
  PortalStatementStatusSchema,
  StatementQuerySchema,
  statementSpanDays,
} from './statement.js';

describe('statement contracts', () => {
  it('accepts a period up to 366 days and refuses the rest', () => {
    expect(StatementQuerySchema.safeParse({ from: '2026-01-01', to: '2027-01-01' }).success).toBe(
      true,
    );
    for (const input of [
      { from: '2026-01-01', to: '2027-01-02' },
      { from: '2026-02-01', to: '2026-01-31' },
      { from: '2026-01-01' },
      { from: '2026-01-01', to: '2026-01-01', customer: 'x' },
      { from: '2026-02-30', to: '2026-03-01' },
    ])
      expect(StatementQuerySchema.safeParse(input).success).toBe(false);
    expect(statementSpanDays('2026-01-01', '2026-01-01')).toBe(1);
  });
  it('starts both screens with the 90 days that end today', () => {
    expect(defaultStatementPeriod('2026-12-05')).toEqual({ from: '2026-09-07', to: '2026-12-05' });
    expect(PortalStatementStatusSchema.safeParse({ enabled: 'yes' }).success).toBe(false);
    expect(PortalStatementStatusSchema.parse({ enabled: false })).toEqual({ enabled: false });
  });
});
