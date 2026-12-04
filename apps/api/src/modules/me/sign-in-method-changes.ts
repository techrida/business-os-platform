// What this API itself changed in a person's sign-in methods during the last minute, and the per-person lease that
// serialises the changes (PROD-U34).
//
// Why: ZITADEL's lists lag its writes by a few seconds (bos-u34 spike S1: right after RemoveTOTP the method list
// still showed TOTP). A lock plus a re-read is not enough: someone removing their last two passkeys one after the other
// would see both still listed on the second try, and lose every way to sign in. So the guards and GET /v1/me/security
// read ZITADEL's lists and then apply the changes recorded here on top.
//
// One row per person in ops.sync_cursors (`users.sign-in-methods:<ZITADEL user id>`), its cursor a JSON document. No
// migration. Each step is its own short transaction, so no transaction is open during a ZITADEL call
// (no-io-in-tx.test.ts). A change is recorded only by the lease holder, right before the ZITADEL call, which also
// fences a holder whose lease expired while it stalled. Times are the database's, so API replicas whose clocks
// differ still agree on who holds the lease and which changes are in force; changes apply in the order recorded.
import { MY_PROFILE_ERROR_CODES } from '@bos/contracts';
import { ConflictException } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { Db } from '../../platform/db/db.module';

/** What a change is, before the record stamps it. */
export type NewSignInMethodChange =
  | { kind: 'passkey_removed'; id: string; pending?: boolean }
  | { kind: 'security_key_removed'; id: string; pending?: boolean }
  | { kind: 'app_removed'; pending?: boolean }
  | { kind: 'app_verified' };

/** A removal: recorded pending before the ZITADEL call, settled when ZITADEL answers. */
export type NewRemoval = Exclude<NewSignInMethodChange, { kind: 'app_verified' }>;

/**
 * A change the guards must see before ZITADEL's lists do. `seq` is its place in the record, given under the row lock:
 * the order the changes happened in. `at` is the database clock (ms) when it was recorded, used only to expire it.
 */
export type SignInMethodChange = NewSignInMethodChange & { seq: number; at: number };

interface ChangeLog {
  holder: string | null;
  /** Database clock (ms). */
  heldUntil: number;
  nextSeq: number;
  changes: SignInMethodChange[];
}

/** How long an app change applies: longer than the lag seen in the spike (a few seconds) by a wide margin. */
export const APP_CHANGE_MS = 60_000;
/**
 * How long a removed key or passkey stays hidden. Its id never comes back, so hiding it changes nothing once ZITADEL's
 * list has caught up; the bound only keeps the record small.
 */
export const KEY_REMOVAL_MS = 15 * 60_000;
/** One request's guard read plus at most two ZITADEL calls of up to 10 s each. */
const LEASE_MS = 30_000;
const CLAIM_TRIES = 20;
const CLAIM_PAUSE_MS = 100;

const EMPTY: ChangeLog = { holder: null, heldUntil: 0, nextSeq: 1, changes: [] };

const nameOf = (zitadelUserId: string) => `users.sign-in-methods:${zitadelUserId}`;

/** The person's methods as the guards and the security section see them. */
export interface SignInMethods {
  hasPassword: boolean;
  authenticatorApp: boolean;
  securityKeys: { id: string; name: string }[];
  passkeys: { id: string; name: string }[];
  otherOneTimeCodes: number;
}

/**
 * ZITADEL's lists with the recent changes applied: removed keys gone; the app as the last app change says.
 *
 * A removal is `pending` from just before the ZITADEL call until ZITADEL answers, and stays pending when the answer
 * never came (a timeout, a 5xx): the method may still work. The guards count a pending removal as done
 * (`countPending`, fail closed); what the person is shown, and the DELETE's "is it there" check, do not, so the item
 * stays listed and a retry calls ZITADEL again.
 */
export function withRecentChanges(
  listed: SignInMethods,
  all: readonly SignInMethodChange[],
  countPending = true,
): SignInMethods {
  const changes = countPending ? all : all.filter((c) => !('pending' in c && c.pending === true));
  const removed = (kind: SignInMethodChange['kind']) =>
    new Set(changes.flatMap((c) => (c.kind === kind && 'id' in c ? [c.id] : [])));
  const passkeys = removed('passkey_removed');
  const keys = removed('security_key_removed');
  const lastApp = changes
    .filter((c) => c.kind === 'app_removed' || c.kind === 'app_verified')
    .sort((a, b) => a.seq - b.seq)
    .at(-1);
  return {
    ...listed,
    authenticatorApp:
      lastApp === undefined ? listed.authenticatorApp : lastApp.kind === 'app_verified',
    securityKeys: listed.securityKeys.filter((k) => !keys.has(k.id)),
    passkeys: listed.passkeys.filter((k) => !passkeys.has(k.id)),
  };
}

/** The changes still in force at database time `now`. */
function fresh(changes: SignInMethodChange[], now: number): SignInMethodChange[] {
  return changes.filter(
    (c) =>
      c.at >=
      now -
        (c.kind === 'app_removed' || c.kind === 'app_verified' ? APP_CHANGE_MS : KEY_REMOVAL_MS),
  );
}

// The database clock in ms. clock_timestamp(), not now(): now() is the transaction's start, taken before the wait for
// the row lock, so a change recorded after a long wait would get a time earlier than the one it waited for.
const DB_NOW_MS = sql`(extract(epoch from clock_timestamp()) * 1000)::float8`;

export class SignInMethodChanges {
  constructor(private readonly db: Db) {}

  /** The changes still in force. */
  async recent(zitadelUserId: string): Promise<SignInMethodChange[]> {
    const result = await this.db.execute<{ cursor: string | null; now_ms: number }>(
      sql`SELECT (SELECT cursor FROM ops.sync_cursors WHERE name = ${nameOf(zitadelUserId)}) AS cursor,
                 ${DB_NOW_MS} AS now_ms`,
    );
    const row = result.rows[0];
    return fresh(parse(row?.cursor ?? undefined).changes, Number(row?.now_ms ?? 0));
  }

  /** Takes the person's lease, waiting up to about two seconds for another holder. False when it stays busy. */
  async claim(zitadelUserId: string, holder: string): Promise<boolean> {
    return (await this.claimFrom(zitadelUserId, holder)) !== null;
  }

  /**
   * claim, answering the `seq` the first change recorded after it gets (null when it stays busy): a change with this
   * seq or later happened after the lease was taken.
   */
  async claimFrom(zitadelUserId: string, holder: string): Promise<number | null> {
    for (let attempt = 0; attempt < CLAIM_TRIES; attempt += 1) {
      const won = await this.update(zitadelUserId, (r, now) => {
        if (r.holder !== null && r.holder !== holder && r.heldUntil > now) return null;
        return { ...r, holder, heldUntil: now + LEASE_MS };
      });
      if (won !== null) return won.nextSeq;
      await new Promise((resolve) => setTimeout(resolve, CLAIM_PAUSE_MS));
    }
    return null;
  }

  /** Records `change` for the holder of the lease and answers it stamped; 409 when the lease is no longer theirs. */
  async record(
    zitadelUserId: string,
    holder: string,
    change: NewSignInMethodChange,
  ): Promise<SignInMethodChange> {
    let stamped: SignInMethodChange | null = null;
    const held = await this.update(zitadelUserId, (r, now) => {
      if (r.holder !== holder || r.heldUntil <= now) return null;
      stamped = { ...change, seq: r.nextSeq, at: now };
      return { ...r, nextSeq: r.nextSeq + 1, changes: [...r.changes, stamped] };
    });
    if (held === null || stamped === null) throw busy();
    return stamped;
  }

  /**
   * Records `change` without the lease, unless an app change was recorded at `since` or later: for a verify ZITADEL
   * accepted after the verifier's lease ran out. A later removal (or verify) is newer than this one and wins. False
   * when it wrote nothing.
   */
  async recordUnlessNewerApp(
    zitadelUserId: string,
    change: NewSignInMethodChange,
    since: number,
  ): Promise<boolean> {
    const written = await this.update(zitadelUserId, (r, now) => {
      const newer = r.changes.some(
        (c) => (c.kind === 'app_removed' || c.kind === 'app_verified') && c.seq >= since,
      );
      if (newer) return null;
      const stamped: SignInMethodChange = { ...change, seq: r.nextSeq, at: now };
      return { ...r, nextSeq: r.nextSeq + 1, changes: [...r.changes, stamped] };
    });
    return written !== null;
  }

  /** Marks a pending removal as done: ZITADEL answered that the method is gone. */
  async settle(zitadelUserId: string, change: SignInMethodChange): Promise<void> {
    await this.update(zitadelUserId, (r) => ({
      ...r,
      changes: r.changes.map((c) => (c.seq === change.seq ? { ...c, pending: false } : c)),
    }));
  }

  /** Takes back a change ZITADEL refused outright, so the method is counted again. */
  async forget(zitadelUserId: string, change: SignInMethodChange): Promise<void> {
    await this.update(zitadelUserId, (r) => ({
      ...r,
      changes: r.changes.filter((c) => c.seq !== change.seq),
    }));
  }

  async release(zitadelUserId: string, holder: string): Promise<void> {
    await this.update(zitadelUserId, (r) =>
      r.holder === holder ? { ...r, holder: null, heldUntil: 0 } : null,
    );
  }

  /** Locks the row, applies `change` at database time (null writes nothing) and answers what it wrote. */
  private async update(
    zitadelUserId: string,
    change: (r: ChangeLog, now: number) => ChangeLog | null,
  ): Promise<ChangeLog | null> {
    const name = nameOf(zitadelUserId);
    return await this.db.transaction(async (tx) => {
      await tx.execute(
        sql`INSERT INTO ops.sync_cursors (name, cursor) VALUES (${name}, ${JSON.stringify(EMPTY)})
            ON CONFLICT (name) DO NOTHING`,
      );
      const result = await tx.execute<{ cursor: string }>(
        sql`SELECT cursor FROM ops.sync_cursors WHERE name = ${name} FOR UPDATE`,
      );
      const clock = await tx.execute<{ now_ms: number }>(sql`SELECT ${DB_NOW_MS} AS now_ms`);
      const now = Number(clock.rows[0]?.now_ms ?? 0);
      const current = parse(result.rows[0]?.cursor);
      const next = change({ ...current, changes: fresh(current.changes, now) }, now);
      if (next === null) return null;
      await tx.execute(
        sql`UPDATE ops.sync_cursors SET cursor = ${JSON.stringify(next)}, updated_at = now()
            WHERE name = ${name}`,
      );
      return next;
    });
  }
}

export function busy(): ConflictException {
  return new ConflictException({
    code: MY_PROFILE_ERROR_CODES.changeInProgress,
    message: 'Another change to your sign-in methods is still running. Try again in a moment.',
  });
}

function parse(cursor: string | undefined): ChangeLog {
  if (cursor === undefined) return EMPTY;
  try {
    const value = JSON.parse(cursor) as Partial<ChangeLog>;
    const changes = Array.isArray(value.changes)
      ? value.changes.filter((c) => typeof c.seq === 'number')
      : [];
    return {
      holder: typeof value.holder === 'string' ? value.holder : null,
      heldUntil: typeof value.heldUntil === 'number' ? value.heldUntil : 0,
      nextSeq:
        typeof value.nextSeq === 'number'
          ? value.nextSeq
          : Math.max(0, ...changes.map((c) => c.seq)) + 1,
      changes,
    };
  } catch {
    return EMPTY;
  }
}
