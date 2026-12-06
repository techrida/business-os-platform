// Migration 0345 (packages/db/migrations/0345_finance_permissions.sql) writes, for databases that existed before it,
// the Finance grants this tool seeds for new ones. The SQL cannot import anything, so it holds a literal copy. This
// test is the drift alarm: its rows are exactly DEFAULT_ROLE_PERMISSIONS restricted to FINANCE_P7_PERMISSIONS, for
// every role, the Founder included.
import { readFileSync } from 'node:fs';

import { DEFAULT_ROLE_PERMISSIONS, FINANCE_P7_PERMISSIONS } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

const SQL = readFileSync(
  new URL('../../../packages/db/migrations/0345_finance_permissions.sql', import.meta.url),
  'utf8',
);

function sqlGrants(): string[] {
  const block =
    /INSERT INTO app\.role_permissions[\s\S]*?FROM \(VALUES\n([\s\S]*?)\n\s*\) AS grants/.exec(SQL);
  if (!block) throw new Error('no grant VALUES block in 0345');
  return (block[1] ?? '').split('\n').map((line) => {
    const m = /^\s*\('(\w+)', '([\w.]+)', '(\w+)'\),?$/.exec(line);
    if (!m) throw new Error(`unparsed grant row: ${line}`);
    return `${m[1] ?? ''}:${m[2] ?? ''}:${m[3] ?? ''}`;
  });
}

describe('migration 0345 against the seed', () => {
  it('grants exactly the Finance keys of DEFAULT_ROLE_PERMISSIONS, for every role', () => {
    const finance = new Set<string>(FINANCE_P7_PERMISSIONS);
    const expected: string[] = [];
    for (const [role, grants] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
      for (const [permission, scope] of Object.entries(grants as Record<string, string>)) {
        if (finance.has(permission)) expected.push(`${role}:${permission}:${scope}`);
      }
    }
    const rows = sqlGrants();
    expect(new Set(rows).size).toBe(rows.length);
    expect(rows).toHaveLength(92);
    expect([...rows].sort()).toEqual([...expected].sort());
  });
});
