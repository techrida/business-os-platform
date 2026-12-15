import { z } from 'zod';

/**
 * The person's live sessions in both sign-in apps: a Valkey set whose members are `<app>:<session ref>`, where the
 * session ref is the 64-hex SHA-256 part of the session key (`ws:sess:<ref>`, `pt:sess:<ref>`). The workspace and
 * portal add a member at sign-in; a member whose session key is gone is stale and is skipped by readers.
 */
export const sessionIndexKey = (zitadelUserId: string): string => `bos:sessions:${zitadelUserId}`;

/**
 * Ends one session. The API writes it (value: the ISO time, expiry: the session's remaining life); the workspace and
 * portal end a session whose revoke key exists on its next read, as they do for `signOutMarkKey`.
 */
export const sessionRevokeKey = (sessionRef: string): string => `bos:sess-revoked:${sessionRef}`;

/** The two apps a person signs in to. Also the prefix of an index member (`<app>:<ref>`). */
export const SIGN_IN_APPS = ['workspace', 'portal'] as const;
export const SignInAppSchema = z.enum(SIGN_IN_APPS);
export type SignInApp = z.infer<typeof SignInAppSchema>;

/** The header the BFF sets on session calls: the caller's own session ref, so the API can mark "This device". */
export const SESSION_REF_HEADER = 'x-session-ref';

/** A session ref: the SHA-256 hex of a session id (the `<ref>` of `ws:sess:<ref>`). Never the id itself. */
export const SessionRefSchema = z.string().regex(/^[0-9a-f]{64}$/);
export type SessionRef = z.infer<typeof SessionRefSchema>;

const isoDateTime = z.iso.datetime({ offset: true });

/**
 * One open session of the caller. `startedAt` comes from the sign-in log (null for a session that started before the
 * log existed); `lastSeenAt` is null from the API, which cannot read sealed records, and the BFF fills both for the
 * sessions of its own app.
 */
export const SessionDtoSchema = z.strictObject({
  ref: SessionRefSchema,
  app: SignInAppSchema,
  browser: z.string(),
  system: z.string(),
  ip: z.string().nullable(),
  startedAt: isoDateTime.nullable(),
  lastSeenAt: isoDateTime.nullable(),
  current: z.boolean(),
});
export type SessionDto = z.infer<typeof SessionDtoSchema>;

/** One past sign-in of the caller, newest first. */
export const SignInDtoSchema = z.strictObject({
  at: isoDateTime,
  app: SignInAppSchema,
  browser: z.string(),
  system: z.string(),
  ip: z.string().nullable(),
});
export type SignInDto = z.infer<typeof SignInDtoSchema>;

/** What the BFF reports once after a sign-in. */
export const RecordSignInBodySchema = z.strictObject({
  app: SignInAppSchema,
  sessionRef: SessionRefSchema,
  ip: z.string().max(64).nullable(),
  userAgent: z.string().max(500).nullable(),
});
export type RecordSignInBody = z.infer<typeof RecordSignInBodySchema>;

export const RevokeOthersResultSchema = z.strictObject({ revoked: z.number().int().nonnegative() });
export type RevokeOthersResult = z.infer<typeof RevokeOthersResultSchema>;
