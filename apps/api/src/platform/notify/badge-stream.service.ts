// Live badge (X-C17): one LISTEN connection per API process fans committed badge changes out to the open streams
// of NotifyController.stream. Its own pg Client, not a pool client, so it never takes a pool slot.
import { Injectable, type OnModuleDestroy } from '@nestjs/common';

import { CoreConfig } from '../config/config';

@Injectable()
export class BadgeStreamService implements OnModuleDestroy {
  constructor(private readonly config: CoreConfig) {}

  /** Calls `onChange` each time the person's counts may have changed; returns the function that stops it. */
  subscribe(_tenantId: string, _userId: string, _onChange: () => void): () => void {
    throw new Error('not implemented');
  }

  async onModuleDestroy(): Promise<void> {}
}
