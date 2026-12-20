// The phone numbers of party contacts (0981): several per person, each with its own country. A contact's numbers
// are written as a whole set inside the transaction that creates or changes the contact (the rows carry no
// version of their own), and read back primary first, then in their saved order.
import { type PartyPhone, type PartyPhoneInput, PartyPhonesSchema } from '@bos/contracts';
import { partyContactPhones } from '@bos/db';
import { BadRequestException } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import type { Db, DbTransaction } from '../../platform/db/db.module';
import { storedCountry } from './parties.normalize';

/**
 * Replaces the numbers of one contact with `phones`, in their array order (`sort_order` is the index). A non-empty
 * set needs exactly one primary: when none is marked the first row becomes it, two or more marked is a 400, as are
 * a number listed twice and a number that is not valid for its country. An empty list removes every number.
 */
export async function replaceContactPhones(
  tx: DbTransaction,
  input: { tenantId: string; contactId: string; phones: readonly PartyPhoneInput[] },
): Promise<void> {
  const { tenantId, contactId } = input;
  const marked = input.phones.some((phone) => phone.isPrimary);
  const phones = input.phones.map((phone, index) => ({
    ...phone,
    isPrimary: marked ? phone.isPrimary : index === 0,
  }));
  const checked = PartyPhonesSchema.safeParse(phones);
  if (!checked.success) {
    const message = checked.error.issues[0]?.message ?? 'invalid phone numbers';
    throw new BadRequestException({
      code: 'bad_request',
      message,
      fieldErrors: { phones: message },
    });
  }
  const saved = checked.data;
  await tx
    .delete(partyContactPhones)
    .where(
      and(eq(partyContactPhones.tenantId, tenantId), eq(partyContactPhones.contactId, contactId)),
    );
  if (saved.length === 0) return;
  await tx.insert(partyContactPhones).values(
    saved.map((phone, index) => ({
      tenantId,
      contactId,
      country: phone.country,
      e164: phone.e164,
      label: phone.label ?? null,
      sortOrder: index,
      isPrimary: phone.isPrimary,
    })),
  );
}

/**
 * The numbers of each contact in `contactIds`, primary first, then in their saved order. Every id is a key of the
 * result; a contact without numbers maps to an empty list.
 */
export async function loadContactPhones(
  q: Db | DbTransaction,
  tenantId: string,
  contactIds: readonly string[],
): Promise<Map<string, PartyPhone[]>> {
  const byContact = new Map<string, PartyPhone[]>(contactIds.map((id) => [id, []]));
  if (contactIds.length === 0) return byContact;
  const rows = await q
    .select({
      contactId: partyContactPhones.contactId,
      country: partyContactPhones.country,
      e164: partyContactPhones.e164,
      label: partyContactPhones.label,
      isPrimary: partyContactPhones.isPrimary,
    })
    .from(partyContactPhones)
    .where(
      and(
        eq(partyContactPhones.tenantId, tenantId),
        inArray(partyContactPhones.contactId, [...contactIds]),
      ),
    )
    .orderBy(
      sql`${partyContactPhones.isPrimary} DESC`,
      asc(partyContactPhones.sortOrder),
      asc(partyContactPhones.id),
    );
  for (const { contactId, country, ...phone } of rows) {
    byContact.get(contactId)?.push({ ...phone, country: storedCountry(country) });
  }
  return byContact;
}
