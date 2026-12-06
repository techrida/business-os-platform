// The adapters this process knows, by key. Each module that owns an adapter registers it at start.
import { Injectable } from '@nestjs/common';

import type { IntegrationAdapter } from './adapter';
import { ADAPTER_KEY_PATTERN } from './integrations.constants';

@Injectable()
export class AdapterRegistry {
  private readonly adapters = new Map<string, IntegrationAdapter>();

  register(adapter: IntegrationAdapter): void {
    if (!ADAPTER_KEY_PATTERN.test(adapter.key)) {
      throw new Error(`adapter key ${adapter.key} must match [a-z][a-z0-9_]*`);
    }
    const known = this.adapters.get(adapter.key);
    if (known === adapter) return; // a module imported twice
    if (known !== undefined) throw new Error(`adapter ${adapter.key} is registered twice`);
    for (const name of Object.keys(adapter.operations)) {
      if (!ADAPTER_KEY_PATTERN.test(name)) {
        throw new Error(`operation ${name} of adapter ${adapter.key} must match [a-z][a-z0-9_]*`);
      }
    }
    this.adapters.set(adapter.key, adapter);
  }

  get(key: string): IntegrationAdapter | undefined {
    return this.adapters.get(key);
  }

  /** Sorted by key. */
  list(): readonly IntegrationAdapter[] {
    return [...this.adapters.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }
}
