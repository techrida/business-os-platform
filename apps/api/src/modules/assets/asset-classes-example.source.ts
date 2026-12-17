import { assetClasses } from '@bos/db';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { ExampleConfigSource } from '../gl/engine/example-config.registry';
export const assetClassesExampleSource: ExampleConfigSource = {
  table: 'asset_classes',
  area: 'depreciation',
  async countExample(tx, scope) {
    const [result] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(assetClasses)
      .where(
        and(
          eq(assetClasses.tenantId, scope.tenantId),
          eq(assetClasses.organizationId, scope.organizationId),
          eq(assetClasses.isExample, true),
        ),
      );
    return result?.count ?? 0;
  },
  async markReviewed(tx, scope, ids, signoffId) {
    if (!ids.length) return 0;
    const rows = await tx
      .update(assetClasses)
      .set({ isExample: false, signoffId, updatedAt: new Date() })
      .where(
        and(
          eq(assetClasses.tenantId, scope.tenantId),
          eq(assetClasses.organizationId, scope.organizationId),
          inArray(assetClasses.id, [...ids]),
          eq(assetClasses.isExample, true),
        ),
      )
      .returning({ id: assetClasses.id });
    return rows.length;
  },
};
