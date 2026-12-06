// Stock cost figures in the audit trail (P7 S00): a reader without inventory.cost.read loses the cost and value columns
// of the Supply tables and keeps every other column; a reader with it gets the event untouched. Pure, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/audit/supply-cost-redaction.test.ts
import { type AuditEventDto, AuditEventDtoSchema, type Permission } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { withoutCostFigures } from './cost-redaction';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const caller = { tenantId: id(1), organizationId: id(2) };

let seq = 0;
/** An event as AuditService.list returns it, with canonical text the way Postgres prints the jsonb. */
function event(entityType: string, before: unknown, after: unknown): AuditEventDto {
  seq += 1;
  const text = (v: unknown) => (v === null ? null : JSON.stringify(v));
  return AuditEventDtoSchema.parse({
    id: String(seq),
    tenantId: caller.tenantId,
    organizationId: caller.organizationId,
    chainMonth: '2026-11-01',
    seq,
    occurredAt: '2026-11-19T10:00:00.000000Z',
    actorKind: 'user',
    actorId: id(3),
    actorDisplayName: 'Asha',
    action: `${entityType}.${before === null ? 'insert' : 'update'}`,
    entityType,
    entityId: id(100 + seq),
    before,
    after,
    meta: null,
    canonical: { before: text(before), after: text(after), meta: null },
    ip: null,
    userAgent: null,
    correlationId: 'corr-1',
    prevHash: '00'.repeat(32),
    hash: 'ab'.repeat(32),
  });
}

const SUPPLY_COST_COLUMNS: readonly (readonly [string, readonly string[]])[] = [
  ['catalog_items', ['standard_cost']],
  ['stock_movements', ['value_npr']],
  ['stock_item_costs', ['value_npr']],
  ['stock_serials', ['cost_npr']],
  ['receipt_lines', ['stock_value_npr']],
  ['delivery_order_lines', ['cost_npr']],
  ['stock_issue_lines', ['cost_npr']],
  ['stock_adjustments', ['total_value_npr']],
  ['stock_adjustment_lines', ['unit_value_npr', 'value_npr']],
  ['stock_count_lines', ['variance_value_npr']],
  ['stock_return_lines', ['value_npr', 'billed_value_npr', 'unbilled_value_npr']],
];

function supplyEvent(table: string, keys: readonly string[]): AuditEventDto {
  const row: Record<string, string> = { id: id(50), note: 'kept' };
  for (const key of keys) row[key] = '100.00';
  return event(table, null, row);
}

describe('Supply cost figures in the audit trail (P7)', () => {
  it.each(SUPPLY_COST_COLUMNS)(
    'hides %s cost columns without inventory.cost.read',
    (table, keys) => {
      const after = withoutCostFigures(supplyEvent(table, keys)).after as Record<string, unknown>;
      for (const key of keys) expect(after, key).not.toHaveProperty(key);
      expect(after.note).toBe('kept');
    },
  );

  it('keeps them for a reader with inventory.cost.read', () => {
    const allowed = new Set<Permission>(['inventory.cost.read']);
    for (const [table, keys] of SUPPLY_COST_COLUMNS) {
      const e = supplyEvent(table, keys);
      expect(withoutCostFigures(e, allowed), table).toBe(e);
    }
  });
});
