// The email addresses of vendor contacts (0985): several per person, normalised to lower-case, at most one primary.
// Mirrors contact-phones and the customer contact email helpers; the contact's scalar email_norm stays the primary
// email so existing procurement, portal and billing callers keep reading it unchanged.
import {
  normalizeEmailAddress,
  type PartyEmail,
  type PartyEmailInput,
  PartyEmailsSchema,
} from '@bos/contracts';
import { vendorContactEmails, vendorContacts } from '@bos/db';
import { BadRequestException } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { type Db, type DbTransaction } from '../../platform/db/db.module';

/** The legacy `email` / new `emails` fields as one list for a create. */
export function vendorEmailsForCreate(body: {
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
 * replaces it with that one primary address; `emails` replaces the whole list.
 */
export function vendorEmailsForUpdate(body: {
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
export function vendorPrimaryEmailOf(emails: readonly PartyEmailInput[]): string | null {
  if (emails.length === 0) return null;
  const primary = emails.find((email) => email.isPrimary) ?? emails[0];
  return primary === undefined ? null : normalizeEmailAddress(primary.email);
}

/**
 * Replaces the emails of one vendor contact with `emails`, in their array order (`sort_order` is the index). A
 * non-empty set needs exactly one primary: when none is marked the first row becomes it, two or more marked is a 400,
 * as are an address listed twice and an invalid address. An empty list removes every email and clears the contact's
 * scalar email_norm. Returns the saved rows, primary first then saved order.
 */
export async function replaceVendorContactEmails(
  tx: DbTransaction,
  input: { tenantId: string; contactId: string; emails: readonly PartyEmailInput[] },
  now: Date,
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
  const primary = vendorPrimaryEmailOf(saved);
  await tx
    .delete(vendorContactEmails)
    .where(
      and(eq(vendorContactEmails.tenantId, tenantId), eq(vendorContactEmails.contactId, contactId)),
    );
  if (saved.length > 0) {
    await tx.insert(vendorContactEmails).values(
      saved.map((email, index) => ({
        tenantId,
        contactId,
        emailNorm: email.email,
        label: email.label ?? null,
        sortOrder: index,
        isPrimary: email.isPrimary,
        createdAt: now,
      })),
    );
  }
  await tx
    .update(vendorContacts)
    .set({ emailNorm: primary })
    .where(
      and(
        eq(vendorContacts.tenantId, tenantId),
        eq(vendorContacts.id, contactId),
        sql`${vendorContacts.emailNorm} IS DISTINCT FROM ${primary}`,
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

/** The emails of each contact in `contactIds`, primary first, then in saved order. */
export async function loadVendorContactEmails(
  db: Db | DbTransaction,
  tenantId: string,
  contactIds: readonly string[],
): Promise<Map<string, PartyEmail[]>> {
  const byContact = new Map<string, PartyEmail[]>(contactIds.map((id) => [id, []]));
  if (contactIds.length === 0) return byContact;
  const rows = await db
    .select({
      contactId: vendorContactEmails.contactId,
      email: vendorContactEmails.emailNorm,
      label: vendorContactEmails.label,
      isPrimary: vendorContactEmails.isPrimary,
    })
    .from(vendorContactEmails)
    .where(
      and(
        eq(vendorContactEmails.tenantId, tenantId),
        inArray(vendorContactEmails.contactId, [...contactIds]),
      ),
    )
    .orderBy(
      sql`${vendorContactEmails.isPrimary} DESC`,
      asc(vendorContactEmails.sortOrder),
      asc(vendorContactEmails.id),
    );
  for (const { contactId, ...email } of rows) {
    byContact.get(contactId)?.push({ ...email, label: email.label ?? null });
  }
  return byContact;
}
