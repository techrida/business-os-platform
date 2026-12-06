// Posting gates hold back one owner's events until a date (P7 unit F06; names/finance/api.md section 3). F35
// registers the gate for owner 'supply'. A gated event gets no journal, no exception and is not counted as unposted.
import type { PostingEventType } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';

export interface PostingGate {
  owner: PostingEventType['owner'];
  /** First accounting date from which this owner's events get a journal. null: none of them posts yet. */
  postsFrom(tx: DbTransaction, scope: TxScope): Promise<string | null>;
}

@Injectable()
export class PostingGateRegistry {
  private readonly byOwner = new Map<PostingEventType['owner'], PostingGate>();

  register(gate: PostingGate): void {
    if (this.byOwner.has(gate.owner)) {
      throw new Error(`posting gate for "${gate.owner}" is already registered`);
    }
    this.byOwner.set(gate.owner, gate);
  }

  gateFor(owner: PostingEventType['owner']): PostingGate | undefined {
    return this.byOwner.get(owner);
  }
}
