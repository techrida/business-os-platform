// Email addresses of a party contact: several per person, each normalised to lower-case, with at most one primary.
// Mirrors phones.ts. This module must not import crm.ts or document-style.ts: crm imports it and re-exports
// EmailSchema/emailInput so existing callers keep one import path.
import { z } from 'zod';

import { EMAIL_LABELS, MAX_PARTY_EMAILS } from './constants/emails.js';
export { EMAIL_LABELS, MAX_PARTY_EMAILS } from './constants/emails.js';

export const EmailLabelSchema = z.enum(EMAIL_LABELS);
export type EmailLabel = z.infer<typeof EmailLabelSchema>;

/**
 * An email address a person typed or pasted. Whitespace around it (a pasted trailing space or line break) is trimmed
 * before the check, so it never fails validation or a lookup; characters inside are kept, so an inner space is still
 * refused. Use it for write input only: read schemas return the address as stored.
 */
export const emailInput = (max: number) => z.string().trim().pipe(z.email().max(max));
export const EmailSchema = emailInput(254);

/** The canonical stored form of an email address: trimmed and lower-case. */
export const normalizeEmailAddress = (email: string): string => email.trim().toLowerCase();

const emailValue = EmailSchema.transform(normalizeEmailAddress);

const partyEmailShape = {
  email: emailValue,
  label: EmailLabelSchema.nullable().optional(),
  isPrimary: z.boolean(),
};

/** One email row as a form or import sends it. */
export const PartyEmailInputSchema = z.strictObject(partyEmailShape);
export type PartyEmailInput = z.infer<typeof PartyEmailInputSchema>;

/** One email row as the API returns it. */
export const PartyEmailSchema = z.strictObject(partyEmailShape);
export type PartyEmail = z.infer<typeof PartyEmailSchema>;

/**
 * A person's email addresses, in display order. None is fine; otherwise exactly one is primary and no address is
 * listed twice.
 */
export const PartyEmailsSchema = z
  .array(PartyEmailInputSchema)
  .max(MAX_PARTY_EMAILS)
  .superRefine((emails, ctx) => {
    if (emails.length === 0) return;
    const primaries = emails.filter((email) => email.isPrimary).length;
    if (primaries !== 1) {
      ctx.addIssue({
        code: 'custom',
        message: primaries === 0 ? 'mark one email as primary' : 'only one email can be primary',
      });
    }
    const seen = new Set<string>();
    emails.forEach((email, index) => {
      if (seen.has(email.email)) {
        ctx.addIssue({
          code: 'custom',
          message: 'this email is listed twice',
          path: [index, 'email'],
        });
      }
      seen.add(email.email);
    });
  });
export type PartyEmails = z.infer<typeof PartyEmailsSchema>;

/**
 * The legacy single `email` field beside the new `emails` list: when both are sent, `email` must name the primary
 * email (matching the stored scalar). Null when there is no conflict.
 */
export function contactEmailAliasProblem(
  email: string | null | undefined,
  emails: readonly PartyEmailInput[] | undefined,
): string | null {
  if (email === null || email === undefined || emails === undefined) return null;
  const primary = emails.find((item) => item.isPrimary) ?? emails[0];
  if (primary === undefined) return 'email cannot be set when emails is empty';
  if (primary.email !== normalizeEmailAddress(email)) {
    return 'email must match the primary email in emails';
  }
  return null;
}

/** Shortens a cell for a message, so one long cell cannot push the message past its limit. */
const quoteCell = (value: string): string =>
  `"${value.length > 40 ? `${value.slice(0, 40)}…` : value}"`;

/**
 * Reads an emails cell: addresses separated by semicolons, each trimmed and lower-cased, the first one primary. One
 * leading apostrophe is dropped (the downloaded template guards formula-like cells). An empty cell is no emails.
 */
export function parseEmailsCell(
  cell: string,
): { ok: true; emails: PartyEmailInput[] } | { ok: false; message: string } {
  const text = cell.trim().replace(/^'/, '');
  if (text.trim() === '') return { ok: true, emails: [] };
  const items = text.split(';').map((item) => item.trim());
  if (items.some((item) => item === ''))
    return {
      ok: false,
      message: 'separate email addresses with one semicolon, with no empty item',
    };
  if (items.length > MAX_PARTY_EMAILS)
    return { ok: false, message: `at most ${MAX_PARTY_EMAILS} email addresses` };
  const emails: PartyEmailInput[] = [];
  const seen = new Set<string>();
  for (const [index, item] of items.entries()) {
    if (!EmailSchema.safeParse(item).success)
      return { ok: false, message: `${quoteCell(item)} is not a valid email address` };
    const email = normalizeEmailAddress(item);
    if (seen.has(email)) return { ok: false, message: `${quoteCell(item)} is listed twice` };
    seen.add(email);
    emails.push({ email, isPrimary: index === 0 });
  }
  const list = PartyEmailsSchema.safeParse(emails);
  if (!list.success)
    return { ok: false, message: list.error.issues[0]?.message ?? 'invalid emails' };
  return { ok: true, emails: list.data };
}

/** The canonical text of an emails cell: the normalised addresses, primary first, joined by `;`. */
export const formatEmailsCell = (emails: readonly { email: string }[]): string =>
  emails.map((email) => email.email).join(';');
