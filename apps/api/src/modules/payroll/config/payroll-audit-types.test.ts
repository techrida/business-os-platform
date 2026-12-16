// CI check that every audit record type payroll configuration writes is in the sensitive set and has a rule
// (P7 F28; test U1). No database.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/payroll/config/payroll-audit-types.test.ts
import { readdirSync, readFileSync } from 'node:fs';

import { PEOPLE_AUDIT_RECORD_TYPES } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { PEOPLE_AUDIT_RULES } from '../../../platform/audit/people-redaction.js';

const root = new URL('../../../../../../', import.meta.url);
const TYPES = /entityType:\s*'([a-z0-9_]+)'/g;
const ATTACH = /audit\.attach\('app\.([a-z0-9_]+)'\)/g;

function matches(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].map((match) => match[1] ?? '');
}

describe('payroll configuration audit types (F28)', () => {
  it('U1 every audit record type this unit writes is in the sensitive set and has a rule', () => {
    const dir = new URL('apps/api/src/modules/payroll/config/', root);
    const fromCode: string[] = [];
    for (const entry of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
      if (!entry.endsWith('.ts') || entry.endsWith('.test.ts')) continue;
      fromCode.push(...matches(readFileSync(new URL(entry, dir), 'utf8'), TYPES));
    }
    const sql = readFileSync(
      new URL('packages/db/migrations/0570_payroll_config.sql', root),
      'utf8',
    );
    const found = new Set([...fromCode, ...matches(sql, ATTACH)]);
    expect(found.size).toBeGreaterThan(0);
    expect([...found].sort()).toEqual([
      'payroll_component_versions',
      'payroll_components',
      'payroll_tables',
    ]);
    for (const type of found) {
      expect(PEOPLE_AUDIT_RECORD_TYPES).toContain(type);
      expect(PEOPLE_AUDIT_RULES.has(type), type).toBe(true);
    }
  });
});
