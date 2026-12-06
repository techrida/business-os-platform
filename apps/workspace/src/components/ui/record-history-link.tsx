export interface RecordHistoryLinkProps {
  /** The word the audit trail uses for the record (`audit.audit_events.entity_type`). */
  entityType: string;
  entityId: string;
  /** The page's permission predicate. The link is not rendered unless it grants `audit.read`. */
  can: (permission: string) => boolean;
  className?: string;
}

export function RecordHistoryLink(_props: RecordHistoryLinkProps): React.JSX.Element | null {
  throw new Error('not implemented');
}
