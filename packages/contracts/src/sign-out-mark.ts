/**
 * Ends every workspace and portal session of one person at once. The API writes a new random value to this Valkey key
 * when an admin resets the person's two-step sign-in, deactivates or locks them. Each session records the value it saw
 * at sign-in (absent when there was none), and the session read compares it with the current one: a different value
 * means the session started before the latest sign-out, so it is destroyed and the person signs in again.
 *
 * A random value rather than a counter: should the key ever be lost, a counter would restart and could match an old
 * session again, while a lost random value only signs out the sessions that recorded one. The key has no TTL; the
 * Valkey it lives on runs with `noeviction` (infra/compose/compose.yaml), as BullMQ needs.
 */
export const signOutMarkKey = (zitadelUserId: string): string => `bos:sign-out:${zitadelUserId}`;

/**
 * Names the Valkey the sign-out marks live on (PROD-U40). The API writes a random value here once (SET NX, no TTL) and
 * reports it in its internal readiness answer; the workspace and portal read the same key from their own session Valkey
 * at startup and compare. A different value, or none where the API has one, means the API writes sign-out marks to a
 * Valkey the sign-in apps never read, so signing someone out would silently do nothing.
 */
export const VALKEY_INSTANCE_KEY = 'bos:valkey-instance';
