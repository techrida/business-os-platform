// Example-config sources for payroll configuration (P7 F28).
import { payrollComponentVersions, payrollTables, scoped } from '@bos/db';
import { and, eq, inArray, sql } from 'drizzle-orm';

import type { ExampleConfigSource } from '../../gl/engine/example-config.registry';

export const payrollComponentVersionsExampleSource: ExampleConfigSource = {
  table: 'payroll_component_versions',
  area: 'payroll',
  async countExample(tx, scope) {
    const [result] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(payrollComponentVersions)
      .where(
        scoped(scope).where(payrollComponentVersions, eq(payrollComponentVersions.isExample, true)),
      );
    return result?.count ?? 0;
  },
  async markReviewed(tx, scope, ids, signoffId) {
    if (ids.length === 0) return 0;
    const rows = await tx
      .update(payrollComponentVersions)
      .set({ isExample: false, signoffId, updatedAt: new Date() })
      .where(
        scoped(scope).where(
          payrollComponentVersions,
          and(
            inArray(payrollComponentVersions.id, [...ids]),
            eq(payrollComponentVersions.isExample, true),
          ),
        ),
      )
      .returning({ id: payrollComponentVersions.id });
    return rows.length;
  },
};

export const payrollTablesExampleSource: ExampleConfigSource = {
  table: 'payroll_tables',
  area: 'payroll',
  async countExample(tx, scope) {
    const [result] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(payrollTables)
      .where(scoped(scope).where(payrollTables, eq(payrollTables.isExample, true)));
    return result?.count ?? 0;
  },
  async markReviewed(tx, scope, ids, signoffId) {
    if (ids.length === 0) return 0;
    const rows = await tx
      .update(payrollTables)
      .set({
        isExample: false,
        signoffId,
        updatedAt: new Date(),
        version: sql`${payrollTables.version} + 1`,
      })
      .where(
        scoped(scope).where(
          payrollTables,
          and(inArray(payrollTables.id, [...ids]), eq(payrollTables.isExample, true)),
        ),
      )
      .returning({ id: payrollTables.id });
    return rows.length;
  },
};
