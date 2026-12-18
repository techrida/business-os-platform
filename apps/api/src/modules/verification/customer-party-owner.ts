// The customer adapter of PartyOwnerPort: customers are the `customers` table (the CRM record of a customer party).
import { customerContactEmails, customerContactPhones, customerContacts, customers } from '@bos/db';
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';

import {
  type PartyLabel,
  type PartyOwner,
  type PartyOwnerPort,
  type PartyQuery,
  type ProfileMissing,
} from './party-owner.port';

export class CustomerPartyOwner implements PartyOwnerPort {
  readonly kind = 'customer' as const;
  readonly label = 'Customer';
  readonly writePermission = 'customer.write' as const;

  async findLive(
    q: PartyQuery,
    tenantId: string,
    partyId: string,
  ): Promise<PartyOwner | undefined> {
    const [customer] = await q
      .select({ id: customers.id, ownerUserId: customers.ownerUserId })
      .from(customers)
      .where(
        and(
          eq(customers.tenantId, tenantId),
          eq(customers.id, partyId),
          isNull(customers.mergedIntoId),
        ),
      );
    return customer;
  }

  async ownersOf(
    q: PartyQuery,
    tenantId: string,
    partyIds: readonly string[],
  ): Promise<ReadonlyMap<string, string | null>> {
    if (partyIds.length === 0) return new Map();
    // A merged-away customer still has its cases: reading never filtered on mergedIntoId.
    const rows = await q
      .select({ id: customers.id, ownerUserId: customers.ownerUserId })
      .from(customers)
      .where(and(eq(customers.tenantId, tenantId), inArray(customers.id, [...partyIds])));
    return new Map(rows.map((r) => [r.id, r.ownerUserId]));
  }

  async labelsOf(
    q: PartyQuery,
    tenantId: string,
    partyIds: readonly string[],
  ): Promise<ReadonlyMap<string, PartyLabel>> {
    if (partyIds.length === 0) return new Map();
    const rows = await q
      .select({ id: customers.id, name: customers.legalName, number: customers.number })
      .from(customers)
      .where(and(eq(customers.tenantId, tenantId), inArray(customers.id, [...partyIds])));
    return new Map(rows.map((r) => [r.id, { name: r.name, number: r.number }]));
  }

  async readiness(q: PartyQuery, tenantId: string, partyId: string): Promise<ProfileMissing[]> {
    const [customer] = await q
      .select({ addressLine: customers.addressLine, addressCity: customers.addressCity })
      .from(customers)
      .where(and(eq(customers.tenantId, tenantId), eq(customers.id, partyId)))
      .limit(1);
    if (customer === undefined) return ['address', 'contact'];
    const missing: ProfileMissing[] = [];
    if (customer.addressLine === null || customer.addressCity === null) missing.push('address');
    const liveContact = and(
      eq(customerContacts.tenantId, tenantId),
      eq(customerContacts.customerId, partyId),
      isNull(customerContacts.removedAt),
    );
    const [phone] = await q
      .select({ id: customerContactPhones.id })
      .from(customerContactPhones)
      .innerJoin(
        customerContacts,
        and(
          eq(customerContacts.tenantId, customerContactPhones.tenantId),
          eq(customerContacts.id, customerContactPhones.contactId),
        ),
      )
      .where(and(eq(customerContactPhones.tenantId, tenantId), liveContact))
      .limit(1);
    let hasEmail = false;
    if (phone === undefined) {
      const [scalar] = await q
        .select({ id: customerContacts.id })
        .from(customerContacts)
        .where(and(liveContact, isNotNull(customerContacts.emailNorm)))
        .limit(1);
      hasEmail = scalar !== undefined;
      if (!hasEmail) {
        const [email] = await q
          .select({ id: customerContactEmails.id })
          .from(customerContactEmails)
          .innerJoin(
            customerContacts,
            and(
              eq(customerContacts.tenantId, customerContactEmails.tenantId),
              eq(customerContacts.id, customerContactEmails.contactId),
            ),
          )
          .where(and(eq(customerContactEmails.tenantId, tenantId), liveContact))
          .limit(1);
        hasEmail = email !== undefined;
      }
    }
    if (phone === undefined && !hasEmail) missing.push('contact');
    return missing;
  }

  ownedBy(q: PartyQuery, tenantId: string, userId: string) {
    // A merged-away customer keeps its case, and its owner still reads it (ownersOf does not filter either).
    return q
      .select({ id: customers.id })
      .from(customers)
      .where(and(eq(customers.tenantId, tenantId), eq(customers.ownerUserId, userId)));
  }

  counterparty(partyId: string) {
    return { customerPartyId: partyId };
  }
}
