// The adapters this process knows, by key. Each module that owns an adapter registers it at start.
import { Injectable } from '@nestjs/common';

import type { IntegrationAdapter } from './adapter';

@Injectable()
export class AdapterRegistry {
  register(_adapter: IntegrationAdapter): void {
    throw new Error('not implemented');
  }

  get(_key: string): IntegrationAdapter | undefined {
    throw new Error('not implemented');
  }

  /** Sorted by key. */
  list(): readonly IntegrationAdapter[] {
    throw new Error('not implemented');
  }
}
