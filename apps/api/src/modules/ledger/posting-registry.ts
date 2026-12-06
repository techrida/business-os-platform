// Pure checks of a parsed posting event against the registry of @bos/contracts (P7 unit F01). Used by
// LedgerService.recordPosting before anything is read or written.
import type { PostingEventV2 } from '@bos/contracts';

export function assertRegisteredPosting(event: PostingEventV2): void {
  throw new Error('not implemented');
}

export function assertPostingFx(event: PostingEventV2): void {
  throw new Error('not implemented');
}
