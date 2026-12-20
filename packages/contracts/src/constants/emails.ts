// Moved beside phones.ts so client files can read them without the zod schemas; that file re-exports them.

/** The most email addresses one person (contact) carries. */
export const MAX_PARTY_EMAILS = 5;

/** What an email address is for. Optional on a row. */
export const EMAIL_LABELS = ['work', 'personal', 'billing', 'other'] as const;
