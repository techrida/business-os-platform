import type { ChangeRequestStatus } from '@bos/contracts';
import { Badge } from '@/components/ui/badge';

export const statusLabels: Record<ChangeRequestStatus, string> = {
  submitted: 'Submitted',
  assessing: 'Assessing',
  pending_internal_approval: 'Internal approval',
  pending_customer_approval: 'Customer approval',
  approved: 'Approved',
  applied: 'Applied',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
};

export function RequestStatus({ status }: { status: ChangeRequestStatus }) {
  return (
    <Badge
      tone={
        status === 'approved' || status === 'applied'
          ? 'success'
          : status === 'rejected'
            ? 'error'
            : status === 'withdrawn'
              ? 'neutral'
              : 'pending'
      }
    >
      {statusLabels[status]}
    </Badge>
  );
}

export function dateLabel(value: string) {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(value));
}
