// The API client bodies of X-S08 (7a): what a create request may carry, and the keys a client may be given.
import { describe, expect, it } from 'vitest';

import { CreateApiClientBodySchema, PUBLIC_API_PERMISSIONS } from './api-clients.js';
import { PERMISSIONS } from './authz.js';

const body = (over: Record<string, unknown> = {}) => ({
  name: 'Website leads',
  permissionKeys: ['crm.lead.write'],
  expiresAt: null,
  ...over,
});

describe('API client contracts', () => {
  it('C1 a client name is trimmed, 1 to 120 characters', () => {
    expect(CreateApiClientBodySchema.parse(body({ name: '  Website leads  ' })).name).toBe(
      'Website leads',
    );
    expect(CreateApiClientBodySchema.safeParse(body({ name: '' })).success).toBe(false);
    expect(CreateApiClientBodySchema.safeParse(body({ name: '   ' })).success).toBe(false);
    expect(CreateApiClientBodySchema.safeParse(body({ name: 'x'.repeat(120) })).success).toBe(true);
    expect(CreateApiClientBodySchema.safeParse(body({ name: 'x'.repeat(121) })).success).toBe(
      false,
    );
    expect(CreateApiClientBodySchema.safeParse(body({ extra: 1 })).success).toBe(false);
  });

  it('C2 permission keys: 1 to 50, expiresAt null or an instant with offset', () => {
    expect(CreateApiClientBodySchema.safeParse(body({ permissionKeys: [] })).success).toBe(false);
    expect(
      CreateApiClientBodySchema.safeParse(
        body({ permissionKeys: Array.from({ length: 51 }, (_, i) => `k${i}`) }),
      ).success,
    ).toBe(false);
    expect(CreateApiClientBodySchema.safeParse(body({ expiresAt: '2030-01-01' })).success).toBe(
      false,
    );
    expect(CreateApiClientBodySchema.safeParse(body({ expiresAt: null })).success).toBe(true);
    expect(
      CreateApiClientBodySchema.safeParse(body({ expiresAt: '2030-01-01T00:00:00+05:45' })).success,
    ).toBe(true);
  });

  it('C3 PUBLIC_API_PERMISSIONS holds exactly Create leads', () => {
    expect(PUBLIC_API_PERMISSIONS).toEqual([{ key: 'crm.lead.write', label: 'Create leads' }]);
    const known: ReadonlySet<string> = new Set(PERMISSIONS);
    for (const { key } of PUBLIC_API_PERMISSIONS) expect(known.has(key), key).toBe(true);
  });
});
