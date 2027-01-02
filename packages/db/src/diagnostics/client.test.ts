import { describe, expect, it } from 'vitest';

import {
  assertDiagDatabaseUrl,
  assertUnprivilegedDiagRole,
  DiagConfigError,
  safeDiagError,
  type DiagRoleAttributes,
} from './client.js';

describe('diagnostics db client guard', () => {
  it('accepts only the fixed bos_diag database', () => {
    expect(assertDiagDatabaseUrl('postgres://user:pass@localhost:5432/bos_diag')).toBe('bos_diag');
    expect(assertDiagDatabaseUrl('postgresql://user:pass@db:5432/bos_diag?sslmode=require')).toBe(
      'bos_diag',
    );
  });

  it('refuses the business bos database, *_diag copies, overrides and invalid protocols', () => {
    for (const url of [
      'postgres://user:pass@localhost:5432/bos',
      'postgres://user:pass@localhost:5432/test_diag',
      'postgres://user:pass@localhost:5432/bos_diag_prod',
      'postgres://user:pass@localhost:5432/bos_diag/extra',
      'postgres://user:pass@localhost:5432/bos_diag?dbname=bos',
      'http://localhost:5432/bos_diag',
    ]) {
      expect(() => assertDiagDatabaseUrl(url)).toThrow(DiagConfigError);
    }
  });

  it('refuses privileged runtime roles including BYPASSRLS and object ownership', () => {
    const plain: DiagRoleAttributes = {
      role: 'bos_diag_writer',
      rolsuper: false,
      rolbypassrls: false,
      rolcreatedb: false,
      rolcreaterole: false,
      ownsSchema: false,
      ownsTables: false,
      privilegedMembership: false,
    };
    expect(() => assertUnprivilegedDiagRole(plain)).not.toThrow();
    for (const over of [
      { rolsuper: true },
      { rolbypassrls: true },
      { rolcreatedb: true },
      { rolcreaterole: true },
      { ownsSchema: true },
      { ownsTables: true },
      { privilegedMembership: true },
    ]) {
      expect(() => assertUnprivilegedDiagRole({ ...plain, ...over })).toThrow(DiagConfigError);
    }
  });

  it('never exposes raw pg exception strings', () => {
    const pgError = Object.assign(new Error('select secret-value from diag.event failed'), {
      code: '42501',
    });
    expect(safeDiagError(pgError)).toBe('pg_error:42501');
    expect(safeDiagError(new Error('raw internal wording'))).toBe('unexpected_error');
    expect(safeDiagError(new DiagConfigError('Refusing diagnostics connection'))).toContain(
      'Refusing diagnostics connection',
    );
  });
});
