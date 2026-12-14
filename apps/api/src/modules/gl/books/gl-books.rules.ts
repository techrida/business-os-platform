import type {
  GlBooksDto,
  PostingExceptionCode,
  PostingRunDto,
  PostingRunStatus,
  TieOutDto,
} from '@bos/contracts';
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
  throw new Error('not implemented');
}

export function postingRunDto(row: PostingRunRow): PostingRunDto {
  throw new Error('not implemented');
}

export function exceptionText(code: PostingExceptionCode, detail: Record<string, string>): string {
  throw new Error('not implemented');
}

export function runStatusOf(tieOuts: readonly TieOutDto[]): PostingRunStatus {
  throw new Error('not implemented');
}

export function nextGeneration(currentGeneration: number, maxRunGeneration: number): number {
  throw new Error('not implemented');
}
