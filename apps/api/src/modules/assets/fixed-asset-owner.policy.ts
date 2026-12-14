import type { FixedAssetStatus } from '@bos/contracts';
import { fixedAssets } from '@bos/db';
import { and, eq } from 'drizzle-orm';
import type { ResourceRef } from '../../platform/authz/can';
import { type Db, type DbTransaction } from '../../platform/db/db.module';
import { withTx, systemActor, type TxScope } from '../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../platform/documents/documents.ports';
export interface FixedAssetHead {
  status: FixedAssetStatus;
  tenantId: string;
  organizationId: string;
}
export type FixedAssetHeadLoader = (
  scope: TxScope,
  assetId: string,
  tx?: DbTransaction,
) => Promise<FixedAssetHead | undefined>;
export function drizzleFixedAssetHeadLoader(db: Db): FixedAssetHeadLoader {
  return async (scope, id, tx) => {
    const run = async (t: DbTransaction) => {
      const [row] = await t
        .select({
          status: fixedAssets.status,
          tenantId: fixedAssets.tenantId,
          organizationId: fixedAssets.organizationId,
        })
        .from(fixedAssets)
        .where(
          and(
            eq(fixedAssets.tenantId, scope.tenantId),
            eq(fixedAssets.organizationId, scope.organizationId),
            eq(fixedAssets.id, id),
          ),
        )
        .limit(1)
        .for('share');
      return row as FixedAssetHead | undefined;
    };
    return tx
      ? run(tx)
      : withTx(db, scope, systemActor('fixed-asset-owner'), run, { audit: 'lazy' });
  };
}
export class FixedAssetDocumentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = 'fixed_asset';
  readonly uploadPermission = 'asset.write';
  readonly readPermission = 'asset.read';
  constructor(private readonly load: FixedAssetHeadLoader) {}
  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const h = await this.load(scope, ownerId);
    return h ? { tenantId: h.tenantId, organizationId: h.organizationId } : null;
  }
  async canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    const h = await this.load(scope, ownerId, tx);
    return h !== undefined && h.status !== 'disposed';
  }
}
