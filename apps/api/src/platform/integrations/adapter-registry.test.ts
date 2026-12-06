// The adapter registry (unit X-S06). Run with:
//   pnpm --filter @bos/api exec vitest run src/platform/integrations/adapter-registry.test.ts
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { AdapterOperation, IntegrationAdapter } from './adapter';
import { AdapterRegistry } from './adapter-registry';

const op: AdapterOperation = {
  input: z.unknown(),
  output: z.unknown(),
  run: () => Promise.resolve({ output: null }),
};

const adapter = (key: string, operations: Record<string, AdapterOperation> = { go: op }) =>
  ({
    key,
    configSchema: z.object({}),
    credentialSchema: null,
    operations,
    test: () => Promise.resolve(),
  }) satisfies IntegrationAdapter;

describe('AdapterRegistry', () => {
  it('A1 keys and operation names must be lower snake case, registered once', () => {
    const registry = new AdapterRegistry();
    expect(() => registry.register(adapter('Echo'))).toThrow(
      'adapter key Echo must match [a-z][a-z0-9_]*',
    );
    expect(() => registry.register(adapter('x', { Do: op }))).toThrow(
      'operation Do of adapter x must match [a-z][a-z0-9_]*',
    );
    const first = adapter('x');
    registry.register(first);
    expect(() => registry.register(adapter('x'))).toThrow('adapter x is registered twice');
    expect(() => registry.register(first)).not.toThrow();
    expect(registry.get('x')).toBe(first);
    expect(registry.get('nope')).toBeUndefined();
  });

  it('A2 list is sorted by key', () => {
    const registry = new AdapterRegistry();
    registry.register(adapter('zeta'));
    registry.register(adapter('alpha'));
    expect(registry.list().map((a) => a.key)).toEqual(['alpha', 'zeta']);
  });
});
