// Migration 0355 (packages/db/migrations/0355_people_role_grants.sql) writes, for databases that existed before it,
// the People grants this tool seeds for new ones. The SQL cannot import anything, so it holds literal copies. This
// test is the drift alarm between them: the rows are exactly DEFAULT_ROLE_PERMISSIONS's People permissions (every
// role, founder included), plus the seven staff-base rows of hr that 0355 owns. Later hr defaults (F00, S00) are
// written and tested by their own lanes.
import { readFileSync } from 'node:fs';

import { DEFAULT_ROLE_PERMISSIONS, PEOPLE_PERMISSIONS } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

const SQL = readFileSync(
  new URL('../../../packages/db/migrations/0355_people_role_grants.sql', import.meta.url),
  'utf8',
);

const HR_STAFF_BASE_KEYS: readonly string[] = [
  'profile.avatar.write',
  'memo.create',
  'memo.update',
  'memo.read',
  'documents.upload',
  'documents.read',
  'approvals.requests.read',
];

function sqlGrants(): string[] {
  const block =
    /INSERT INTO app\.role_permissions[\s\S]*?FROM \(VALUES\n([\s\S]*?)\n\s*\) AS grants/.exec(SQL);
  if (!block) throw new Error('no grant VALUES block in 0355');
  return (block[1] ?? '').split('\n').map((line) => {
    const m = /^\s*\('(\w+)', '([\w.]+)', '(\w+)'\),?$/.exec(line);
    if (!m) throw new Error(`unparsed grant row: ${line}`);
    return `${m[1] ?? ''}:${m[2] ?? ''}:${m[3] ?? ''}`;
  });
}

describe('migration 0355 against the seed', () => {
  it('migration 0355 grants exactly the People rows of DEFAULT_ROLE_PERMISSIONS, the hr rows it owns and founder', () => {
    const people = new Set<string>(PEOPLE_PERMISSIONS);
    const expected: string[] = [];
    for (const [role, grants] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
      for (const [permission, scope] of Object.entries(grants as Record<string, string>)) {
        if (people.has(permission) || (role === 'hr' && HR_STAFF_BASE_KEYS.includes(permission))) {
          expected.push(`${role}:${permission}:${scope}`);
        }
      }
    }
    const rows = sqlGrants();
    expect(new Set(rows).size).toBe(rows.length);
    expect([...rows].sort()).toEqual(expected.sort());
    expect(rows).toHaveLength(261);
  });
});
