import type { LeaveRequestPreviewDto } from '@bos/contracts';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { LEAVE_BLOCKER_TEXT, workingDaysText } from '../labels/leave';
import { daysText } from '../labels/leave';

export function LeaveDayCount({
  preview,
  paid,
}: {
  preview: LeaveRequestPreviewDto | null;
  paid: boolean;
}) {
  if (!preview) return null;
  return (
    <section aria-live="polite" className="stack">
      <strong>{workingDaysText(preview.daysCounted)}</strong>
      {preview.skipped.some((h) => h.name) ? (
        <p>
          Skips:{' '}
          {preview.skipped
            .map((h) => h.name)
            .filter(Boolean)
            .join(', ')}
        </p>
      ) : null}
      {paid ? <p>Balance after: {daysText(preview.balanceAfter)}</p> : null}
      {!preview.calendarPublished ? <Badge tone="warning">calendar not published</Badge> : null}
      {preview.blockers.map((code) => (
        <Alert key={code} tone="error">
          {LEAVE_BLOCKER_TEXT[code] ?? code}
        </Alert>
      ))}
    </section>
  );
}
