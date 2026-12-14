import { assetClasses } from '@bos/db';
import { asc, sql } from 'drizzle-orm';
import type { GlLinkOwnerSource } from '../ledger/gl-link-owner.registry';
export const assetClassLinkOwner: GlLinkOwnerSource = {
  ownerType: 'asset_class',
  async listRows(tx, scope) {
    const rows = await tx
      .select({ ownerId: assetClasses.id, label: assetClasses.name, status: assetClasses.status })
      .from(assetClasses)
      .where(
        sql`${assetClasses.tenantId}=${scope.tenantId} AND ${assetClasses.organizationId}=${scope.organizationId}`,
      )
      .orderBy(asc(sql`lower(${assetClasses.name})`), asc(assetClasses.id));
    return rows.map((r) => ({ ownerId: r.ownerId, label: r.label, active: r.status === 'active' }));
  },
};
