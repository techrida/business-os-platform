// Migration 0340 (packages/db/migrations/0340_commercial_permission_grants.sql) writes, for databases that hold grant
// rows, Commercial's 15 P7 permissions as DEFAULT_ROLE_PERMISSIONS holds them, the Founder's 15 included (R-01). The
// SQL cannot import anything, so it holds literal copies. This test is the drift alarm between them.
import { readFileSync } from 'node:fs';

import { DEFAULT_ROLE_PERMISSIONS } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

const SQL = readFileSync(
  new URL('../../../packages/db/migrations/0340_commercial_permission_grants.sql', import.meta.url),
  'utf8',
);

const COMMERCIAL_P7_PERMISSIONS: ReadonlySet<string> = new Set([
  'comments.moderate',
  'reports.commercial.read',
  'reports.export',
  'templates.manage',
  'contract.read',
  'contract.draft',
  'contract.submit',
  'contract.send',
  'contract.sign',
  'contract.terminate',
  'portal.contract.read',
  'portal.contract.sign',
  'project.billing_rates.manage',
  'receivables.hold.manage',
  'receivables.reminder.send',
]);

/** `role:permission:scope` of every row of 0340's VALUES block. The one `--` comment line (R-64) is skipped. */
function sqlGrants(): string[] {
  const block =
    /INSERT INTO app\.role_permissions[\s\S]*?FROM \(VALUES\n([\s\S]*?)\n\s*\) AS grants/.exec(SQL);
  if (!block) throw new Error('no grant VALUES block in 0340');
  return (block[1] ?? '')
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .map((line) => {
      const m = /^\s*\('(\w+)', '([\w.]+)', '(\w+)'\),?$/.exec(line);
      if (!m) throw new Error(`unparsed grant row: ${line}`);
      return `${m[1] ?? ''}:${m[2] ?? ''}:${m[3] ?? ''}`;
    });
}

describe('migration 0340 against the seed', () => {
  it('grants exactly the Commercial permissions of DEFAULT_ROLE_PERMISSIONS, the Founder included', () => {
    const expected: string[] = [];
    for (const [role, grants] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
      for (const [permission, scope] of Object.entries(grants as Record<string, string>)) {
        if (COMMERCIAL_P7_PERMISSIONS.has(permission))
          expected.push(`${role}:${permission}:${scope}`);
      }
    }
    const rows = sqlGrants();
    expect(rows).toHaveLength(49);
    expect(new Set(rows).size).toBe(rows.length);
    expect([...rows].sort()).toEqual(expected.sort());
    expect(rows.filter((row) => row.startsWith('founder:')).sort()).toEqual(
      [...COMMERCIAL_P7_PERMISSIONS].map((permission) => `founder:${permission}:all`).sort(),
    );
  });
});
