import type { PerformanceReviewListItemDto } from '@bos/contracts';

import { PERFORMANCE_REVIEW_STATUS_LABELS } from '@/components/people/labels/performance';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';
import { when } from '@/lib/kernel-format';

export interface ReviewListProps {
  items: readonly PerformanceReviewListItemDto[];
  caption: string;
  /** Added to each row link, for example `?from=team`. */
  linkQuery?: string;
  emptyTitle: string;
  emptyText?: string;
}

export function ReviewList(props: ReviewListProps): React.JSX.Element {
  if (props.items.length === 0) {
    return <EmptyState title={props.emptyTitle}>{props.emptyText}</EmptyState>;
  }
  return (
    <Table caption={props.caption}>
      <thead>
        <tr>
          <Th>Employee</Th>
          <Th>Cycle</Th>
          <Th>Manager</Th>
          <Th>Status</Th>
          <Th>Due</Th>
          <Th pinned>
            <span className="sr-only">Action</span>
          </Th>
        </tr>
      </thead>
      <tbody>
        {props.items.map((item) => (
          <tr key={item.id}>
            <Td>{item.employee.displayName}</Td>
            <Td>{item.cycleName}</Td>
            <Td>{item.manager?.displayName ?? '-'}</Td>
            <Td>
              {PERFORMANCE_REVIEW_STATUS_LABELS[item.status]}
              {item.myTurn ? (
                <>
                  {' '}
                  <Badge tone="info">Your turn</Badge>
                </>
              ) : null}
            </Td>
            <Td>{item.dueOn !== null ? when(item.dueOn, 'date') : '-'}</Td>
            <Td pinned>
              <LinkButton
                variant="secondary"
                size="small"
                href={`/performance/reviews/${encodeURIComponent(item.id)}${props.linkQuery ?? ''}`}
              >
                Open
              </LinkButton>
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
