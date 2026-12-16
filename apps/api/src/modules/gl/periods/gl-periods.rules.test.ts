import { FiscalPeriodDtoSchema, FiscalYearDtoSchema, WorkflowSpecSchema } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  dayAfter,
  dayBefore,
  fiscalPeriodDto,
  fiscalYearDto,
  GL_PERIOD_REOPEN_WORKFLOW_SPEC,
} from './gl-periods.rules';

describe('period rules', () => {
  it('does UTC date arithmetic across month and year boundaries', () => {
    expect(dayAfter('2026-12-31')).toBe('2027-01-01');
    expect(dayBefore('2027-01-01')).toBe('2026-12-31');
  });

  it('maps timestamps to the contract DTOs', () => {
    const now = new Date('2026-12-13T01:02:03.000Z');
    const period = fiscalPeriodDto(
      {
        id: '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a',
        tenantId: '2a2a2a2a-2a2a-4a2a-8a2a-2a2a2a2a2a2a',
        organizationId: '3a3a3a3a-3a3a-4a3a-8a3a-3a3a3a3a3a3a',
        fiscalYearId: '4a4a4a4a-4a4a-4a4a-8a4a-4a4a4a4a4a4a',
        periodNo: 1,
        bsYear: 2083,
        bsMonth: 4,
        name: 'Shrawan 2083',
        startDate: '2026-07-17',
        endDate: '2026-08-16',
        status: 'open',
        softClosedAt: null,
        softClosedBy: null,
        hardClosedAt: null,
        hardClosedBy: null,
        reopenRequestId: null,
        lastReopenReason: null,
        version: 1,
        createdAt: now,
        updatedAt: now,
      } as never,
      null,
    );
    const year = fiscalYearDto(
      {
        id: '5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a',
        label: '2083/84',
        startDate: '2026-07-17',
        endDate: '2027-07-16',
        status: 'open',
        closedAt: null,
        closedBy: null,
        closingJournalId: null,
        createdBy: null,
        version: 1,
        createdAt: now,
        updatedAt: now,
      } as never,
      [period],
    );
    expect(year.createdAt).toBe(now.toISOString());
    expect(year.periods[0]?.createdAt).toBe(now.toISOString());
    expect(year.periods[0]?.notPosted).toBeNull();
    expect(FiscalPeriodDtoSchema.parse(period)).toEqual(period);
    expect(FiscalYearDtoSchema.parse(year)).toEqual(year);
  });

  it('matches the seeded reopen workflow exactly', () => {
    expect(WorkflowSpecSchema.parse(GL_PERIOD_REOPEN_WORKFLOW_SPEC).documentType).toBe(
      'gl_period_reopen',
    );
  });
});
