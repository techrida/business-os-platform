// Integrations contracts (unit X-S06): connection bodies and the call list query.
// Run with: pnpm --filter @bos/contracts test
import { describe, expect, it } from 'vitest';

import {
  CreateConnectionBodySchema,
  ListIntegrationCallsQuerySchema,
  UpdateConnectionBodySchema,
} from './integrations.js';

const GOOD = { adapterKey: 'echo', name: 'Bank', config: {} };

describe('integrations contracts', () => {
  it('C1 a connection name is trimmed and 1 to 120 characters', () => {
    expect(CreateConnectionBodySchema.parse({ ...GOOD, name: '  Bank  ' }).name).toBe('Bank');
    for (const name of ['', '   ', 'x'.repeat(121)]) {
      expect(CreateConnectionBodySchema.safeParse({ ...GOOD, name }).success).toBe(false);
    }
    expect(CreateConnectionBodySchema.safeParse({ ...GOOD, name: 'x'.repeat(120) }).success).toBe(
      true,
    );
  });

  it('C2 bodies refuse unknown fields and a bad adapter key', () => {
    expect(CreateConnectionBodySchema.safeParse({ ...GOOD, x: 1 }).success).toBe(false);
    expect(UpdateConnectionBodySchema.safeParse({ version: 1, x: 1 }).success).toBe(false);
    expect(CreateConnectionBodySchema.safeParse({ ...GOOD, adapterKey: 'Echo' }).success).toBe(
      false,
    );
  });

  it('C3 an update needs a version and can only disable', () => {
    expect(UpdateConnectionBodySchema.safeParse({ name: 'Bank' }).success).toBe(false);
    expect(UpdateConnectionBodySchema.safeParse({ version: 1, status: 'active' }).success).toBe(
      false,
    );
    expect(UpdateConnectionBodySchema.parse({ version: 1, status: 'disabled' })).toEqual({
      version: 1,
      status: 'disabled',
    });
  });

  it('C4 the call list query defaults and limits', () => {
    expect(ListIntegrationCallsQuerySchema.parse({})).toEqual({ limit: 25, offset: 0 });
    expect(ListIntegrationCallsQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
    expect(ListIntegrationCallsQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(ListIntegrationCallsQuerySchema.parse({ limit: '100' }).limit).toBe(100);
  });
});
