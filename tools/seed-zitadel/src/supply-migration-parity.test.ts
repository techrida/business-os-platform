// Migration 0360 (packages/db/migrations/0360_supply_permissions.sql) writes, for databases that existed before it,
// the default grants of the 17 Supply permissions this tool seeds for new ones. The SQL cannot import anything, so it
// holds literal copies. This test is the drift alarm: the VALUES rows of 0360, at the migration's fixed scope `all`,
// are exactly the Supply grants of DEFAULT_ROLE_PERMISSIONS, the Founder included.
import { readFileSync } from 'node:fs';

import { DEFAULT_ROLE_PERMISSIONS } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

const SUPPLY_KEYS: readonly string[] = [
  'catalogue.read',
  'catalogue.write',
  'catalogue.price.write',
  'inventory.stock.read',
  'inventory.cost.read',
  'inventory.warehouse.manage',
  'inventory.stock.move',
  'inventory.delivery.prepare',
  'inventory.delivery.dispatch',
  'inventory.delivery.acknowledge',
  'inventory.return.manage',
  'inventory.adjustment.request',
  'inventory.count.manage',
  'inventory.count.enter',
  'inventory.reorder.manage',
  'inventory.report.read',
  'procurement.report.read',
];

function sqlGrants(): string[] {
  const sql = readFileSync(
    new URL('../../../packages/db/migrations/0360_supply_permissions.sql', import.meta.url),
    'utf8',
  );
  const block = /FROM \(\s*VALUES\n([\s\S]*?)\n\s*\) AS grant_row/.exec(sql);
  if (!block) throw new Error('no grant VALUES block in 0360');
  return (block[1] ?? '').split('\n').map((line) => {
    const m = /^\s*\('(\w+)', '([\w.]+)'\),?$/.exec(line);
    if (!m) throw new Error(`unparsed grant row: ${line}`);
    return `${m[1] ?? ''}:${m[2] ?? ''}:all`;
  });
}

describe('migration 0360 against the seed', () => {
  it('migration 0360 grants exactly the Supply keys of DEFAULT_ROLE_PERMISSIONS, the Founder included', () => {
    const supply = new Set(SUPPLY_KEYS);
    const expected: string[] = [];
    for (const [role, grants] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
      for (const [permission, scope] of Object.entries(grants as Record<string, string>)) {
        if (supply.has(permission)) expected.push(`${role}:${permission}:${scope}`);
      }
    }
    const rows = sqlGrants();
    expect(new Set(rows).size).toBe(rows.length);
    expect(rows).toHaveLength(74);
    expect([...rows].sort()).toEqual(expected.sort());
    expect(rows.filter((row) => row.startsWith('founder:')).sort()).toEqual(
      SUPPLY_KEYS.map((key) => `founder:${key}:all`).sort(),
    );
  });
});
