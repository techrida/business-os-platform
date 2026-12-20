// Primary phone lookup for the customers list (R6A): the primary number of a party's primary contact, read from
// the unified party contacts and phones tables (0981). One query for a whole page, so the list has no N+1.
import { type PartyPhone, PartyPhoneSchema } from '@bos/contracts';
import { partyContactPhones, partyContacts } from '@bos/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';

import type { Db, DbTransaction } from '../../platform/db/db.module';

/**
 * The primary phone of each party in `partyIds`: the primary number of its primary contact, one query for the
 * whole page. A party without a primary contact, or whose primary contact has no primary number, is not a key of
 * the result. Tenant-level tables, so the read filters on the tenant itself; the caller has already limited
 * `partyIds` to customers it may read.
 */
export async function loadPrimaryPhones(
  db: Db | DbTransaction,
  tenantId: string,
  partyIds: readonly string[],
): Promise<Map<string, PartyPhone>> {
  const byParty = new Map<string, PartyPhone>();
  if (partyIds.length === 0) return byParty;
  const rows = await db
    .select({
      partyId: partyContacts.partyId,
      country: partyContactPhones.country,
      e164: partyContactPhones.e164,
      label: partyContactPhones.label,
      isPrimary: partyContactPhones.isPrimary,
    })
    .from(partyContacts)
    .innerJoin(
      partyContactPhones,
      and(
        eq(partyContactPhones.tenantId, partyContacts.tenantId),
        eq(partyContactPhones.contactId, partyContacts.id),
        eq(partyContactPhones.isPrimary, true),
      ),
    )
    .where(
      and(
        eq(partyContacts.tenantId, tenantId),
        inArray(partyContacts.partyId, [...partyIds]),
        eq(partyContacts.isPrimary, true),
        isNull(partyContacts.removedAt),
      ),
    );
  for (const { partyId, country, ...phone } of rows) {
    // The list is parsed as strictly as a write; one stored number that no longer passes (a libphonenumber upgrade)
    // is left out of its row rather than failing every page that reads the customers list.
    const checked = PartyPhoneSchema.safeParse({ ...phone, country });
    if (checked.success) byParty.set(partyId, checked.data);
  }
  return byParty;
}
