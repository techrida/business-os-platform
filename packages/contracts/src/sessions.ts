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
