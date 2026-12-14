import type {
  GlBooksDto,
  PostingExceptionCode,
  PostingRunDto,
  PostingRunStatus,
  TieOutDto,
} from '@bos/contracts';
import { GL_ACCOUNT_ROLES } from '@bos/contracts';
import type { glBooks, postingRuns } from '@bos/db';

export type GlBooksRow = typeof glBooks.$inferSelect;
export type PostingRunRow = typeof postingRuns.$inferSelect;

export function glBooksDto(
  row: GlBooksRow | undefined,
  extras: Pick<
    GlBooksDto,
    | 'unpostedEvents'
    | 'openExceptions'
    | 'runningRunId'
    | 'missingRoles'
    | 'exampleRows'
    | 'activeRuleSetId'
  >,
): GlBooksDto {
  const now = new Date().toISOString();
  return {
    state: row?.state ?? 'setup',
    currentGeneration: row?.currentGeneration ?? 0,
    booksStartDate: row?.booksStartDate ?? null,
    trialStartedAt: row?.trialStartedAt?.toISOString() ?? null,
    trialStartedBy: row?.trialStartedBy ?? null,
    openedAt: row?.openedAt?.toISOString() ?? null,
    openedBy: row?.openedBy ?? null,
    lateDatePolicy: row?.lateDatePolicy ?? 'first_open_period',
    roundingToleranceNpr: row?.roundingToleranceNpr ?? '0.05',
    stockValuationStartDate: row?.stockValuationStartDate ?? null,
    version: row?.version ?? 1,
    createdAt: row?.createdAt?.toISOString() ?? null,
    updatedAt: row?.updatedAt?.toISOString() ?? now,
    ...extras,
  };
}

export function postingRunDto(row: PostingRunRow): PostingRunDto {
  return {
    id: row.id,
    kind: row.kind,
    generation: row.generation,
    status: row.status,
    startedBy: row.startedBy,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    cutoffCreatedAt: row.cutoffCreatedAt?.toISOString() ?? null,
    lastEventId: row.lastEventId ?? null,
    eventCount: row.eventCount,
    journalCount: row.journalCount,
    exceptionCount: row.exceptionCount,
    error: row.error ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function exceptionText(code: PostingExceptionCode, detail: Record<string, string>): string {
  switch (code) {
    case 'NO_RULE':
      return detail.nothingToPost === 'true'
        ? 'Nothing to post.'
        : `No posting rule for ${detail.eventType ?? 'this event'}.`;
    case 'NO_ACCOUNT': {
      const roleLabel = GL_ACCOUNT_ROLES.find((role) => role.key === detail.roleKey)?.label;
      return `No account is set for ${roleLabel ?? detail.linkPurpose ?? 'this line'}.`;
    }
    case 'UNBALANCED':
      return `The lines differ by ${detail.differenceNpr ?? 'an unknown amount'}.`;
    case 'PERIOD_CLOSED':
      return `${detail.periodName ?? 'The accounting period'} is closed.`;
    case 'PERIOD_NOT_SET_UP':
      return `No accounting period covers ${detail.accountingDate ?? 'this date'}.`;
    case 'SOURCE_MISSING':
      return 'The document could not be read.';
    case 'EXAMPLE_CONFIG':
      return 'A rule or account is still marked Example.';
    case 'POSTING_REFUSED_BY_DATABASE':
      return 'The posting could not be completed.';
  }
}

export function runStatusOf(tieOuts: readonly TieOutDto[]): PostingRunStatus {
  return tieOuts.every((tieOut) => tieOut.difference === '0.00' || tieOut.explainedBy !== null)
    ? 'clean'
    : 'not_clean';
}

export function nextGeneration(currentGeneration: number, maxRunGeneration: number): number {
  return Math.max(currentGeneration, maxRunGeneration) + 1;
}
