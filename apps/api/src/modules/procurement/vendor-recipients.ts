// Who a vendor email goes to (unit S02), and whether vendor emails are on. Shared by the RFQ and PO emails here and by
// the acknowledgement reminder (S07).
import { idpOrgs, partyContacts, users } from '@bos/db';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';

import type { Db, DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { readSetting } from '../../platform/settings/settings.service';

export interface VendorRecipients {
  emails: string[];
  usedPrimaryContact: boolean;
}

/**
 * The vendor's active portal users, lower-cased, de-duplicated and sorted; when it has none, its primary contact (if
 * that contact has an email); else nobody.
 */
export async function resolveVendorRecipients(
  tx: DbTransaction,
  scope: TxScope,
  vendorId: string,
): Promise<VendorRecipients> {
  const portalUsers = await tx
    .select({ email: users.email })
    .from(users)
    .innerJoin(idpOrgs, eq(idpOrgs.id, users.idpOrgId))
    .where(
      and(
        eq(users.tenantId, scope.tenantId),
        eq(idpOrgs.tenantId, scope.tenantId),
        eq(users.status, 'active'),
        eq(idpOrgs.kind, 'vendor'),
        eq(idpOrgs.partyId, vendorId),
        isNotNull(users.email),
      ),
    );
  const emails = [
    ...new Set(
      portalUsers.map((u) => (u.email ?? '').trim().toLowerCase()).filter((e) => e !== ''),
    ),
  ].sort();
  if (emails.length > 0) return { emails, usedPrimaryContact: false };

  const [primary] = await tx
    .select({ emailNorm: partyContacts.emailNorm })
    .from(partyContacts)
    .where(
      and(
        eq(partyContacts.tenantId, scope.tenantId),
        eq(partyContacts.partyId, vendorId),
        eq(partyContacts.isPrimary, true),
        isNull(partyContacts.removedAt),
        isNotNull(partyContacts.emailNorm),
      ),
    )
    .limit(1);
  if (primary?.emailNorm) return { emails: [primary.emailNorm], usedPrimaryContact: true };
  return { emails: [], usedPrimaryContact: false };
}

/**
 * "Emails to vendors" (`outbound.vendor_emails`, off by default) for the acting company, read through the caller's
 * own transaction or handle: a caller that already holds a pooled connection never waits for a second one.
 */
export async function vendorEmailsEnabled(q: Db | DbTransaction, scope: TxScope): Promise<boolean> {
  const { value } = await readSetting(q, scope, 'outbound.vendor_emails');
  return value === true;
}
