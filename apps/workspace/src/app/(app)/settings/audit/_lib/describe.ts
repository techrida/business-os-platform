import type { AuditEventDto } from '@bos/contracts';

/** Who made the change, in words. */
export function auditActorLabel(
  _event: Pick<AuditEventDto, 'actorKind' | 'actorId' | 'actorDisplayName'>,
): string {
  throw new Error('not implemented');
}

/** One line about what changed. */
export function auditSummary(_event: Pick<AuditEventDto, 'entityType' | 'before' | 'after'>): string {
  throw new Error('not implemented');
}

/** `entityType` and `entityId` as one line, for the event page. */
export function auditRecordLabel(_event: Pick<AuditEventDto, 'entityType' | 'entityId'>): string {
  throw new Error('not implemented');
}
