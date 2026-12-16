// The vendor adapter of PartyOwnerPort: a vendor is the `vendors` row of a vendor party. VendorsModule registers it
// with VerificationService when the module starts, so the KYB case of a vendor opens through the same routes as a
// customer's. It writes with `vendor.write` and names the vendor in the authz `vendorPartyId` field.
import { vendorContactEmails, vendorContactPhones, vendorContacts, vendors } from '@bos/db';
import { and, eq, inArray, isNotNull, notInArray } from 'drizzle-orm';

import {
  type PartyLabel,
  type PartyOwner,
  type PartyOwnerPort,
  type PartyQuery,
  type ProfileMissing,
} from '../verification/party-owner.port';

export class VendorPartyOwner implements PartyOwnerPort {
  readonly kind = 'vendor' as const;
  readonly label = 'Vendor';
  readonly writePermission = 'vendor.write' as const;

  /**
   * A blocked or archived vendor gets no new case; its old case stays readable (`ownersOf`). The share lock makes a
   * case opening wait for a discard that is committing, then find the vendor archived (PROD-U39).
   */
  async findLive(
    q: PartyQuery,
    tenantId: string,
    partyId: string,
  ): Promise<PartyOwner | undefined> {
    const [vendor] = await q
      .select({ id: vendors.id, ownerUserId: vendors.ownerUserId })
      .from(vendors)
      .where(
        and(
          eq(vendors.tenantId, tenantId),
          eq(vendors.id, partyId),
          notInArray(vendors.status, ['blocked', 'archived']),
        ),
      )
      .for('share');
    return vendor;
  }

  async ownersOf(
    q: PartyQuery,
    tenantId: string,
    partyIds: readonly string[],
  ): Promise<ReadonlyMap<string, string | null>> {
    if (partyIds.length === 0) return new Map();
    const rows = await q
      .select({ id: vendors.id, ownerUserId: vendors.ownerUserId })
      .from(vendors)
      .where(and(eq(vendors.tenantId, tenantId), inArray(vendors.id, [...partyIds])));
    return new Map(rows.map((r) => [r.id, r.ownerUserId]));
  }

  /** The legal name of each vendor; vendors carry no number. */
  async labelsOf(
    q: PartyQuery,
    tenantId: string,
    partyIds: readonly string[],
  ): Promise<ReadonlyMap<string, PartyLabel>> {
    if (partyIds.length === 0) return new Map();
    const rows = await q
      .select({ id: vendors.id, name: vendors.legalName })
      .from(vendors)
      .where(and(eq(vendors.tenantId, tenantId), inArray(vendors.id, [...partyIds])));
    return new Map(rows.map((r) => [r.id, { name: r.name, number: null }]));
  }

  async readiness(q: PartyQuery, tenantId: string, partyId: string): Promise<ProfileMissing[]> {
    const [vendor] = await q
      .select({
        kind: vendors.kind,
        pan: vendors.pan,
        addressLine: vendors.addressLine,
        addressCity: vendors.addressCity,
      })
      .from(vendors)
      .where(and(eq(vendors.tenantId, tenantId), eq(vendors.id, partyId)))
      .limit(1);
    if (vendor === undefined) return ['address', 'contact', 'pan'];
    const missing: ProfileMissing[] = [];
    if (vendor.addressLine === null || vendor.addressCity === null) missing.push('address');
    const contact = and(
      eq(vendorContacts.tenantId, tenantId),
      eq(vendorContacts.vendorId, partyId),
    );
    const [phone] = await q
      .select({ id: vendorContactPhones.id })
      .from(vendorContactPhones)
      .innerJoin(
        vendorContacts,
        and(
          eq(vendorContacts.tenantId, vendorContactPhones.tenantId),
          eq(vendorContacts.id, vendorContactPhones.contactId),
        ),
      )
      .where(and(eq(vendorContactPhones.tenantId, tenantId), contact))
      .limit(1);
    let hasEmail = false;
    if (phone === undefined) {
      const [scalar] = await q
        .select({ id: vendorContacts.id })
        .from(vendorContacts)
        .where(and(contact, isNotNull(vendorContacts.emailNorm)))
        .limit(1);
      hasEmail = scalar !== undefined;
      if (!hasEmail) {
        const [email] = await q
          .select({ id: vendorContactEmails.id })
          .from(vendorContactEmails)
          .innerJoin(
            vendorContacts,
            and(
              eq(vendorContacts.tenantId, vendorContactEmails.tenantId),
              eq(vendorContacts.id, vendorContactEmails.contactId),
            ),
          )
          .where(and(eq(vendorContactEmails.tenantId, tenantId), contact))
          .limit(1);
        hasEmail = email !== undefined;
      }
    }
    if (phone === undefined && !hasEmail) missing.push('contact');
    if (vendor.kind !== 'foreign' && (vendor.pan === null || !/^[0-9]{9}$/.test(vendor.pan))) {
      missing.push('pan');
    }
    return missing;
  }

  /** Every vendor the user owns, blocked or archived ones included: their old cases stay readable. */
  ownedBy(q: PartyQuery, tenantId: string, userId: string) {
    return q
      .select({ id: vendors.id })
      .from(vendors)
      .where(and(eq(vendors.tenantId, tenantId), eq(vendors.ownerUserId, userId)));
  }

  counterparty(partyId: string) {
    return { vendorPartyId: partyId };
  }
}
