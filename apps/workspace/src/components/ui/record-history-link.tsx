// "View history" on a record page: the audit log filtered to that record. A cross-lane contract
// (names/platform/ui.md); lane pages pass their own permission check.
import Link from 'next/link';

export interface RecordHistoryLinkProps {
  /** The word the audit trail uses for the record (`audit.audit_events.entity_type`). */
  entityType: string;
  entityId: string;
  /** The page's permission predicate. The link is not rendered unless it grants `audit.read`. */
  can: (permission: string) => boolean;
  className?: string;
}

export function RecordHistoryLink({
  entityType,
  entityId,
  can,
  className,
}: RecordHistoryLinkProps): React.JSX.Element | null {
  if (!can('audit.read')) return null;
  const href = `/settings/audit?${new URLSearchParams({ entityType, entityId }).toString()}`;
  return (
    <Link href={href} className={className}>
      View history
    </Link>
  );
}
