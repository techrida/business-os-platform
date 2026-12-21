// Reads shared by VendorsService, the daily KYC expiry check, comments and global search. Free functions let the
// expiry check run in the worker without VendorsService, which needs VerificationService and DocumentsModule.
import type { PartyKind, Permission } from '@bos/contracts';
import { parties, vendors, verificationCases } from '@bos/db';
import { and, eq, getTableColumns, sql, type SQL } from 'drizzle-orm';

import type { Principal } from '../../platform/authz/principal';
import { type Db, type DbTransaction } from '../../platform/db/db.module';
import { type KycItem } from './vendors.rules';

/** The slim vendor role profile (`app.vendors`, 0981). */
export type VendorRow = typeof vendors.$inferSelect;

/** One vendor profile joined with its organization's identity fields (`app.parties`). */
export interface VendorJoinedRow extends VendorRow {
  legalName: string;
  website: string | null;
  panVatNo: string | null;
  industry: string | null;
  kind: PartyKind;
  vatRegistered: boolean;
  addressLine: string | null;
  addressCity: string | null;
  country: string;
  defaultCurrency: string | null;
  partyCode: string;
}

/** The organization columns a vendor read needs, beside the slim profile. */
export const vendorPartyColumns = {
  legalName: parties.legalName,
  website: parties.website,
  panVatNo: parties.panVatNo,
  industry: parties.industry,
  kind: parties.kind,
  vatRegistered: parties.vatRegistered,
  addressLine: parties.addressLine,
  addressCity: parties.addressCity,
  country: parties.country,
  defaultCurrency: parties.defaultCurrency,
  partyCode: parties.code,
} as const;

/** Every vendor profile column plus the party columns, for a select joined to `app.parties`. */
export function vendorPartySelect() {
  return { ...getTableColumns(vendors), ...vendorPartyColumns };
}

/** The vendor-party join condition. */
export function vendorPartyJoin() {
  return and(eq(parties.tenantId, vendors.tenantId), eq(parties.id, vendors.id));
}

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

/** The vendor profile joined with its organization, or undefined when it is missing or another tenant's. */
export async function findVendor(
  q: Db | DbTransaction,
  tenantId: string,
  id: string,
): Promise<VendorJoinedRow | undefined> {
  const [row] = await q
    .select(vendorPartySelect())
    .from(vendors)
    .innerJoin(parties, vendorPartyJoin())
    .where(and(eq(vendors.tenantId, tenantId), eq(vendors.id, id)));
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
