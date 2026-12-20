// The email addresses of party contacts (0981): several per person, normalised to lower-case, at most one
// primary. Mirrors party-contact-phones.ts. A contact's emails are replaced as a whole set inside the transaction
// that creates or changes the contact, and read back primary first, then in saved order. The contact's scalar
// email_norm stays the primary email so callers that read the scalar keep working.
import {
  type PartyEmail,
  type PartyEmailInput,
  PartyEmailsSchema,
  normalizeEmailAddress,
} from '@bos/contracts';
import { partyContactEmails, partyContacts } from '@bos/db';
import { BadRequestException } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import type { Db, DbTransaction } from '../../platform/db/db.module';

/** The legacy `email` / new `emails` fields as one list for a create. */
export function emailsForCreate(body: {
  email?: string | undefined;
  emails?: readonly PartyEmailInput[] | undefined;
}): PartyEmailInput[] {
  if (body.emails !== undefined) return [...body.emails];
  if (body.email !== undefined) {
    return [{ email: normalizeEmailAddress(body.email), isPrimary: true }];
  }
  return [];
}

/**
 * The list for an update, or undefined when the body sends neither field. `email: null` clears the list; a string
 * replaces it with that one primary address; `emails` replaces the whole list.
 */
export function emailsForUpdate(body: {
  email?: string | null | undefined;
  emails?: readonly PartyEmailInput[] | undefined;
}): PartyEmailInput[] | undefined {
  if (body.emails !== undefined) return [...body.emails];
  if (body.email !== undefined) {
    return body.email === null
      ? []
      : [{ email: normalizeEmailAddress(body.email), isPrimary: true }];
  }
  return undefined;
}

/** The primary email of a list (the marked primary, else the first), or null when the list is empty. */
export function primaryEmailOf(emails: readonly PartyEmailInput[]): string | null {
  if (emails.length === 0) return null;
  const primary = emails.find((email) => email.isPrimary) ?? emails[0];
  return primary === undefined ? null : normalizeEmailAddress(primary.email);
}

/**
 * Normalises and validates an email list for a write. A non-empty list becomes exactly one primary (the first
 * when none is marked); two or more marked, an address listed twice or an invalid address is a 400.
 */
export function normalizeEmailList(emails: readonly PartyEmailInput[]): PartyEmailInput[] {
  if (emails.length === 0) return [];
  const marked = emails.some((email) => email.isPrimary);
  const normalized = emails.map((email, index) => ({
    ...email,
    isPrimary: marked ? email.isPrimary : index === 0,
  }));
  const checked = PartyEmailsSchema.safeParse(normalized);
  if (!checked.success) {
    const message = checked.error.issues[0]?.message ?? 'invalid email addresses';
    throw new BadRequestException({
      code: 'bad_request',
      message,
      fieldErrors: { emails: message },
    });
  }
  return checked.data;
}

/**
 * Replaces the emails of one contact with `emails`, in their array order (`sort_order` is the index). A non-empty
 * set needs exactly one primary: when none is marked the first row becomes it, two or more marked is a 400, as are
 * an address listed twice and an invalid address. An empty list removes every email and clears the contact's
 * scalar email_norm. Returns the saved rows, primary first then saved order.
 */
export async function replaceContactEmails(
  tx: DbTransaction,
  input: { tenantId: string; contactId: string; emails: readonly PartyEmailInput[] },
): Promise<PartyEmail[]> {
  const { tenantId, contactId } = input;
  const saved = normalizeEmailList(input.emails);
  const primary = primaryEmailOf(saved);
  await tx
    .delete(partyContactEmails)
    .where(
      and(eq(partyContactEmails.tenantId, tenantId), eq(partyContactEmails.contactId, contactId)),
    );
  if (saved.length > 0) {
    await tx.insert(partyContactEmails).values(
      saved.map((email, index) => ({
        tenantId,
        contactId,
        emailNorm: normalizeEmailAddress(email.email),
        label: email.label ?? null,
        sortOrder: index,
        isPrimary: email.isPrimary,
      })),
    );
  }
  await tx
    .update(partyContacts)
    .set({ emailNorm: primary })
    .where(
      and(
        eq(partyContacts.tenantId, tenantId),
        eq(partyContacts.id, contactId),
        sql`${partyContacts.emailNorm} IS DISTINCT FROM ${primary}`,
      ),
    );
  return [...saved]
    .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
    .map((email) => ({
      email: normalizeEmailAddress(email.email),
      label: email.label ?? null,
      isPrimary: email.isPrimary,
    }));
}

/**
 * The emails of each contact in `contactIds`, primary first, then in their saved order. Every id is a key of the
 * result; a contact without emails maps to an empty list.
 */
export async function loadContactEmails(
  q: Db | DbTransaction,
  tenantId: string,
  contactIds: readonly string[],
): Promise<Map<string, PartyEmail[]>> {
  const byContact = new Map<string, PartyEmail[]>(contactIds.map((id) => [id, []]));
  if (contactIds.length === 0) return byContact;
  const rows = await q
    .select({
      contactId: partyContactEmails.contactId,
      email: partyContactEmails.emailNorm,
      label: partyContactEmails.label,
      isPrimary: partyContactEmails.isPrimary,
    })
    .from(partyContactEmails)
    .where(
      and(
        eq(partyContactEmails.tenantId, tenantId),
        inArray(partyContactEmails.contactId, [...contactIds]),
      ),
    )
    .orderBy(
      sql`${partyContactEmails.isPrimary} DESC`,
      asc(partyContactEmails.sortOrder),
      asc(partyContactEmails.id),
    );
  for (const { contactId, ...email } of rows) {
    byContact.get(contactId)?.push({ ...email, label: email.label ?? null });
  }
  return byContact;
}
