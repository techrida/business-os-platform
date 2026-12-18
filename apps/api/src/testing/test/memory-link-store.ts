import type { LinkStore } from '../../platform/documents/signed-link';

export class MemoryLinkStore implements LinkStore {
  private readonly keys = new Set<string>();

  claim(key: string): Promise<boolean> {
    if (this.keys.has(key)) return Promise.resolve(false);
    this.keys.add(key);
    return Promise.resolve(true);
  }
}
