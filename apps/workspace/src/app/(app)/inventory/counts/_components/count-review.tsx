'use client';

import type { StockCountView } from '@bos/contracts';

import { Panel } from '@/components/ui/panel';

export function CountReview({ variance, lines }: Pick<StockCountView, 'variance' | 'lines'>) {
  const serialDifference = lines.some(
    (line) =>
      (line.missingSerialNos?.length ?? 0) > 0 || (line.unexpectedSerialNos?.length ?? 0) > 0,
  );
  const noDifferences = variance !== null && Number(variance.quantity) === 0 && !serialDifference;
  return (
    <Panel title="Review">
      {noDifferences
        ? 'No differences. Review closes the count.'
        : 'Review creates one stock adjustment for the differences. It goes to the approvers with the count sheet attached.'}
    </Panel>
  );
}
