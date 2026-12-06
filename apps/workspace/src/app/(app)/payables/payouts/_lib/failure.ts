import type { ProcFailure } from '../../../procurement/orders/_lib/failure-core';

export function payoutFailure(_err: unknown): ProcFailure {
  throw new Error('not built yet');
}
