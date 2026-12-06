import { describe, expect, it } from 'vitest';

import { ShellResponseSchema } from './me.js';

const me = {
  userId: 'zitadel-user-1',
  tenantId: '3f0c5a52-7c2e-4d0b-9a55-0e8d1d6a3b11',
  organizationId: '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
  orgKind: 'staff',
  partyId: null,
  roles: ['finance'],
  correlationId: 'shell-test-0001',
};
const branding = { displayName: 'Acme', logo: null };

describe('ShellResponseSchema', () => {
  it('accepts a shell body with any display value and refuses one without me', () => {
    expect(ShellResponseSchema.safeParse({ me, branding, display: null }).success).toBe(true);
    expect(ShellResponseSchema.safeParse({ me, branding, display: { x: 1 } }).success).toBe(true);
    expect(ShellResponseSchema.safeParse({ branding, display: null }).success).toBe(false);
  });
});
