import 'server-only';

import type { RetentionRunDto, RetentionStatusDto } from '@bos/contracts';

import type { Session } from './session';

export function getRetentionStatus(_session: Session): Promise<RetentionStatusDto> {
  throw new Error('not implemented');
}

export function listRetentionRuns(
  _session: Session,
  _query?: { limit?: number; offset?: number },
): Promise<{ items: RetentionRunDto[]; total: number }> {
  throw new Error('not implemented');
}
