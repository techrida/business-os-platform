// Reads shared by VendorsService, the daily KYC expiry check, comments and global search. Free functions let the
// expiry check run in the worker without VendorsService, which needs VerificationService and DocumentsModule.
import type { Permission } from '@bos/contracts';
import { vendors, verificationCases } from '@bos/db';
import { and, eq, sql, type SQL } from 'drizzle-orm';

import type { Principal } from '../../platform/authz/principal';
import { type Db, type DbTransaction } from '../../platform/db/db.module';
import { type KycItem } from './vendors.rules';

export type VendorRow = typeof vendors.$inferSelect;

/** The SQL twin of the vendor read check; tenant reach and grant scope stay the same for every caller. */
export function vendorVisibleWhere(tenantId: string, p: Principal, action: Permission): SQL {
  const none = sql`false`;
  if (p.status !== 'active' || p.orgKind !== 'staff') return none;
  const inTenant = eq(vendors.tenantId, tenantId);
  switch (p.grants.get(action)) {
    case 'all':
      return inTenant;
    case 'own':
      return and(inTenant, eq(vendors.ownerUserId, p.userId)) as SQL;
    default:
      return none;
  }
}

/** The vendor row under `FOR UPDATE`: lifecycle moves, contacts and accounts of one vendor run one at a time. */
export async function lockVendor(
  tx: DbTransaction,
  tenantId: string,
  id: string,
): Promise<VendorRow | undefined> {
  const [row] = await tx
    .select()
    .from(vendors)
    .where(and(eq(vendors.tenantId, tenantId), eq(vendors.id, id)))
    .for('update');
  return row;
}

/** The KYB case of the vendor party: its status and the checklist items the expiry check reads. */
export async function kybCaseOf(
  q: Db | DbTransaction,
  tenantId: string,
  partyId: string,
): Promise<{ status: string; items: KycItem[] } | undefined> {
  const [row] = await q
    .select({ status: verificationCases.status, checklist: verificationCases.checklist })
    .from(verificationCases)
    .where(and(eq(verificationCases.tenantId, tenantId), eq(verificationCases.partyId, partyId)));
  if (row === undefined) return undefined;
  return {
    status: row.status,
    items: (Array.isArray(row.checklist) ? row.checklist : []) as KycItem[],
  };
}
