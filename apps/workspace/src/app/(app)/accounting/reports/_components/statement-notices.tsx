import type { StatementDto } from '@bos/contracts';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { BooksBanner } from '@/components/ui/books-banner';

export function StatementNotices({
  dto,
  canEditLayouts,
}: {
  dto: StatementDto | null;
  canEditLayouts: boolean;
}) {
  if (dto === null) {
    return (
      <Alert tone="info">
        This report has no active layout yet.
        {canEditLayouts ? (
          <div>
            <Link href="/settings/report-layouts">Set up report layouts</Link>
          </div>
        ) : null}
      </Alert>
    );
  }

  return (
    <>
      <BooksBanner
        state={dto.booksState}
        unpostedEvents={dto.unpostedEvents}
        reviewed={dto.reviewed}
      />
      {dto.unmappedCodes.length > 0 ? (
        <Alert tone="warning">
          Some accounts are on no line of this layout: {dto.unmappedCodes.join(', ')}. Change the
          layout in Settings &gt; Report layouts.
        </Alert>
      ) : null}
    </>
  );
}
