// Item categories as a link owner on Finance's links tab (P7 unit S22): Supply's posting events carry the item
// category, and Finance links each category to its accounts. Categories are tenant-wide.
import { catalogCategories } from '@bos/db';
import { asc, eq, sql } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { GlLinkOwnerRow, GlLinkOwnerSource } from '../../ledger/gl-link-owner.registry';

export const catalogCategoryLinkOwner: GlLinkOwnerSource = {
  ownerType: 'catalog_category',
  async listRows(tx: DbTransaction, scope: TxScope): Promise<GlLinkOwnerRow[]> {
    const rows = await tx
      .select({
        id: catalogCategories.id,
        code: catalogCategories.code,
        name: catalogCategories.name,
        status: catalogCategories.status,
      })
      .from(catalogCategories)
      .where(eq(catalogCategories.tenantId, scope.tenantId))
      .orderBy(asc(sql`lower(${catalogCategories.code})`));
    return rows.map((r) => ({
      ownerId: r.id,
      label: `${r.code} ${r.name}`,
      active: r.status === 'active',
    }));
  },
};
