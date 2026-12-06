'use client';

export interface AuditFilterOption {
  value: string;
  label: string;
}

export function AuditFilters(_props: {
  from: string;
  to: string;
  actorId: string;
  action: string;
  entityType: string;
  people: readonly AuditFilterOption[];
  actions: readonly string[];
  recordTypes: readonly string[];
}): React.JSX.Element {
  throw new Error('not implemented');
}
