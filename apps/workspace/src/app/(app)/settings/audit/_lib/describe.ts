// The words of the audit log: who made a change and one line about what changed. Pure, so the list page, the event
// page and their tests share one rule.
import type { AuditEventDto } from '@bos/contracts';

const ACTOR_KIND_LABELS: Readonly<Record<string, string>> = {
  user: 'Unknown person',
  system: 'System',
  zitadel: 'Sign-in service',
  seed: 'Setup data',
  machine: 'API client',
};

const SUMMARY_KEYS_SHOWN = 5;

/** Who made the change, in words. */
export function auditActorLabel(
  event: Pick<AuditEventDto, 'actorKind' | 'actorId' | 'actorDisplayName'>,
): string {
  const name = event.actorDisplayName?.trim();
  if (name) return name;
  const kind: string = event.actorKind;
  return ACTOR_KIND_LABELS[kind] ?? kind;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** One line about what changed. */
export function auditSummary({
  entityType,
  before,
  after,
}: Pick<AuditEventDto, 'entityType' | 'before' | 'after'>): string {
  if (entityType === 'settings' && isObject(after) && typeof after.key === 'string') {
    const version = typeof after.version === 'number' ? ` (version ${after.version})` : '';
    return `Setting ${after.key}${version}`;
  }
  if ((before === null || before === undefined) && isObject(after)) return 'Created';
  if ((after === null || after === undefined) && isObject(before)) return 'Deleted';
  if (isObject(before) && isObject(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .sort()
      .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
    if (keys.length === 0) return 'No field changed';
    const more =
      keys.length > SUMMARY_KEYS_SHOWN ? ` and ${keys.length - SUMMARY_KEYS_SHOWN} more` : '';
    return `Changed: ${keys.slice(0, SUMMARY_KEYS_SHOWN).join(', ')}${more}`;
  }
  return '-';
}

/** `entityType` and `entityId` as one line, for the event page. */
export function auditRecordLabel({
  entityType,
  entityId,
}: Pick<AuditEventDto, 'entityType' | 'entityId'>): string {
  return `${entityType} ${entityId}`;
}
