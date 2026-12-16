// The email addresses of customer contacts (0985): several per person, normalised to lower-case, at most one
// primary. Mirrors contact-phones.ts: a contact's emails are written as a whole set inside the transaction that
// creates or changes the contact, and read back primary first, then in saved order. The contact's scalar email_norm
// stays the primary email so existing CRM, billing and portal callers keep reading it unchanged.
import {
  normalizeEmailAddress,
  type PartyEmail,
  type PartyEmailInput,
  PartyEmailsSchema,
} from '@bos/contracts';
import { customerContactEmails, customerContacts } from '@bos/db';
import { BadRequestException } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { type Db, type DbTransaction } from '../../platform/db/db.module';

/** The legacy `email` / new `emails` fields as one list for a create. */
export function emailsForCreate(body: {
  email?: string | undefined;
  emails?: readonly PartyEmailInput[] | undefined;
}): PartyEmailInput[] {
  if (body.emails !== undefined) return [...body.emails];
  if (body.email !== undefined)
    return [{ email: normalizeEmailAddress(body.email), isPrimary: true }];
  return [];
}

/**
 * The list for an update, or undefined when the body sends neither field. `email: null` clears the list; a string
 * replaces it with that one primary address (existing callers); `emails` replaces the whole list.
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
 * Replaces the emails of one contact with `emails`, in their array order (`sort_order` is the index). A non-empty set
 * needs exactly one primary: when none is marked the first row becomes it, two or more marked is a 400, as are an
 * address listed twice and an invalid address. An empty list removes every email and clears the contact's scalar
 * email_norm. Returns the saved rows, primary first then saved order.
 */
export async function replaceContactEmails(
  tx: DbTransaction,
  input: { tenantId: string; contactId: string; emails: readonly PartyEmailInput[] },
): Promise<PartyEmail[]> {
  const { tenantId, contactId } = input;
  const marked = input.emails.some((email) => email.isPrimary);
  const emails = input.emails.map((email, index) => ({
    ...email,
    isPrimary: marked ? email.isPrimary : index === 0,
  }));
  const checked = PartyEmailsSchema.safeParse(emails);
  if (!checked.success) {
    const message = checked.error.issues[0]?.message ?? 'invalid email addresses';
    throw new BadRequestException({
      code: 'bad_request',
      message,
      fieldErrors: { emails: message },
    });
  }
  const saved = checked.data;
  const primary = primaryEmailOf(saved);
  await tx
    .delete(customerContactEmails)
    .where(
      and(
        eq(customerContactEmails.tenantId, tenantId),
        eq(customerContactEmails.contactId, contactId),
      ),
    );
  if (saved.length > 0) {
    await tx.insert(customerContactEmails).values(
      saved.map((email, index) => ({
        tenantId,
        contactId,
        emailNorm: email.email,
        label: email.label ?? null,
        sortOrder: index,
        isPrimary: email.isPrimary,
      })),
    );
  }
  await tx
    .update(customerContacts)
    .set({ emailNorm: primary })
    .where(
      and(
        eq(customerContacts.tenantId, tenantId),
        eq(customerContacts.id, contactId),
        sql`${customerContacts.emailNorm} IS DISTINCT FROM ${primary}`,
      ),
    );
  return [...saved]
    .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
    .map((email) => ({
      email: email.email,
      label: email.label ?? null,
      isPrimary: email.isPrimary,
    }));
}

/**
 * The emails of each contact in `contactIds`, primary first, then in their saved order. Every id is a key of the
 * result; a contact without emails maps to an empty list.
 */
export async function loadContactEmails(
  db: Db | DbTransaction,
  tenantId: string,
  contactIds: readonly string[],
): Promise<Map<string, PartyEmail[]>> {
  const byContact = new Map<string, PartyEmail[]>(contactIds.map((id) => [id, []]));
  if (contactIds.length === 0) return byContact;
  const rows = await db
    .select({
      contactId: customerContactEmails.contactId,
      email: customerContactEmails.emailNorm,
      label: customerContactEmails.label,
      isPrimary: customerContactEmails.isPrimary,
    })
    .from(customerContactEmails)
    .where(
      and(
        eq(customerContactEmails.tenantId, tenantId),
        inArray(customerContactEmails.contactId, [...contactIds]),
      ),
    )
    .orderBy(
      sql`${customerContactEmails.isPrimary} DESC`,
      asc(customerContactEmails.sortOrder),
      asc(customerContactEmails.id),
    );
  for (const { contactId, ...email } of rows) {
    byContact.get(contactId)?.push({ ...email, label: email.label ?? null });
  }
  return byContact;
}
