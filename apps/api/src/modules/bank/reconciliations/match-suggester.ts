import type { BankMatchSuggestionDto } from '@bos/contracts';
import { Dec } from '@bos/money-rules';

export interface SuggestStatementLine {
  id: string;
  txnDate: string;
  lineNo: number;
  signed: string;
  reference: string | null;
  description: string;
}

export interface SuggestBookLine {
  journalLineId: string;
  date: string;
  signed: string;
  sourceNumber: string | null;
  memo: string | null;
}

export function suggestMatches(
  statement: readonly SuggestStatementLine[],
  book: readonly SuggestBookLine[],
): BankMatchSuggestionDto[] {
  const used = new Set<string>();
  const suggestions: BankMatchSuggestionDto[] = [];
  const orderedStatement = [...statement].sort(
    (a, b) => a.txnDate.localeCompare(b.txnDate) || a.lineNo - b.lineNo,
  );

  for (const line of orderedStatement) {
    const candidates = book
      .filter(
        (candidate) =>
          !used.has(candidate.journalLineId) &&
          new Dec(candidate.signed).eq(line.signed) &&
          dayDistance(line.txnDate, candidate.date) <= 3,
      )
      .sort(
        (a, b) =>
          dayDistance(line.txnDate, a.date) - dayDistance(line.txnDate, b.date) ||
          a.journalLineId.localeCompare(b.journalLineId),
      );
    const norm = (value: string) => value.toLowerCase().replace(/\s+/g, '');
    const descriptionAndReference = norm(line.description + (line.reference ?? ''));
    const candidateWithReference = candidates.find((candidate) => {
      const sourceNumber = candidate.sourceNumber === null ? '' : norm(candidate.sourceNumber);
      const reference = line.reference === null ? '' : norm(line.reference);
      const sourceAndMemo = norm((candidate.sourceNumber ?? '') + (candidate.memo ?? ''));

      return (
        (sourceNumber.length >= 3 && descriptionAndReference.includes(sourceNumber)) ||
        (reference.length >= 3 && sourceAndMemo.includes(reference))
      );
    });

    if (candidateWithReference) {
      suggestions.push({
        statementLineId: line.id,
        journalLineIds: [candidateWithReference.journalLineId],
        reason: 'reference',
      });
      used.add(candidateWithReference.journalLineId);
    } else if (candidates.length === 1) {
      suggestions.push({
        statementLineId: line.id,
        journalLineIds: [candidates[0]!.journalLineId],
        reason: 'amount_date',
      });
      used.add(candidates[0]!.journalLineId);
    }
  }

  return suggestions;
}

export function dayDistance(a: string, b: string): number {
  return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;
}
