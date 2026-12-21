import {
  type FiscalPeriodDto,
  type FiscalYearDto,
  GL_PERIOD_REOPEN_DOCUMENT_TYPE,
} from '@bos/contracts';
import { fiscalPeriods, fiscalYears } from '@bos/db';

type FiscalPeriodRow = typeof fiscalPeriods.$inferSelect;
type FiscalYearRow = typeof fiscalYears.$inferSelect;

export function dayAfter(isoDate: string): string {
  const day = new Date(`${isoDate}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
}

export function dayBefore(isoDate: string): string {
  const day = new Date(`${isoDate}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}

export function fiscalPeriodDto(row: FiscalPeriodRow, notPosted: number | null): FiscalPeriodDto {
  return {
    id: row.id,
    fiscalYearId: row.fiscalYearId,
    periodNo: row.periodNo,
    bsYear: row.bsYear,
    bsMonth: row.bsMonth,
    name: row.name,
    startDate: row.startDate,
    endDate: row.endDate,
    status: row.status,
    softClosedAt: row.softClosedAt?.toISOString() ?? null,
    softClosedBy: row.softClosedBy,
    hardClosedAt: row.hardClosedAt?.toISOString() ?? null,
    hardClosedBy: row.hardClosedBy,
    reopenRequestId: row.reopenRequestId,
    lastReopenReason: row.lastReopenReason,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    notPosted,
  };
}

export function fiscalYearDto(row: FiscalYearRow, periods: FiscalPeriodDto[]): FiscalYearDto {
  return {
    id: row.id,
    label: row.label,
    startDate: row.startDate,
    endDate: row.endDate,
    status: row.status,
    closedAt: row.closedAt?.toISOString() ?? null,
    closedBy: row.closedBy,
    closingJournalId: row.closingJournalId,
    createdBy: row.createdBy,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    periods,
  };
}

/** Copy of the seed workflow specification; finance-migration-parity.test.ts pins it. */
export const GL_PERIOD_REOPEN_WORKFLOW_SPEC: unknown = {
  documentType: GL_PERIOD_REOPEN_DOCUMENT_TYPE,
  steps: [
    {
      id: 'founder',
      kind: 'role',
      role: 'founder',
      reason: 'The Founder approves reopening a closed accounting period',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};
