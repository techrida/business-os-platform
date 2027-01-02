import { describe, expect, it } from 'vitest';

import { assertDiagDatabaseUrl } from './client.js';

describe('diagnostics db client guard', () => {
  it('accepts bos_diag and *_diag databases', () => {
    expect(assertDiagDatabaseUrl('postgres://user:pass@localhost:5432/bos_diag')).toBe('bos_diag');
    expect(assertDiagDatabaseUrl('postgresql://user:pass@db:5432/test_diag')).toBe('test_diag');
  });

  it('refuses the business bos database and invalid protocols', () => {
    expect(() => assertDiagDatabaseUrl('postgres://user:pass@localhost:5432/bos')).toThrow(
      /Refusing diagnostics connection/,
    );
    expect(() => assertDiagDatabaseUrl('postgres://user:pass@localhost:5432/zitadel')).toThrow(
      /Refusing diagnostics connection/,
    );
    expect(() => assertDiagDatabaseUrl('http://localhost:5432/bos_diag')).toThrow(
      /postgres:\/\//,
    );
  });
});
