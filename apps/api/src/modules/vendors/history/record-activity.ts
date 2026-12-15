import type { AuditEventDto, RecordActivityRow } from '@bos/contracts';
import type { AuditService } from '../../../platform/audit/audit.service';
import type { TxScope } from '../../../platform/db/tx';

export const ACTIVITY_PREFIXES: readonly string[] = ['procurement.', 'vendor.'];

export function activityLabel(_action: string): string {
  throw new Error('not implemented');
}

export function activityDetail(_action: string, _before: unknown, _after: unknown): string | null {
  throw new Error('not implemented');
}

export function toActivityRows(_events: readonly AuditEventDto[]): RecordActivityRow[] {
  throw new Error('not implemented');
}

export async function recordActivity(
  _audit: AuditService,
  _scope: TxScope,
  _entityType: string,
  _entityId: string,
): Promise<RecordActivityRow[]> {
  throw new Error('not implemented');
}
