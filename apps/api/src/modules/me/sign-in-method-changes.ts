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
// fences a holder whose lease expired while it stalled.
import { MY_PROFILE_ERROR_CODES } from '@bos/contracts';
import { ConflictException } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { Db } from '../../platform/db/db.module';

/** A change the guards must see before ZITADEL's lists do. */
export type SignInMethodChange =
  | { kind: 'passkey_removed'; id: string; at: number }
  | { kind: 'security_key_removed'; id: string; at: number }
  | { kind: 'app_removed'; at: number }
  | { kind: 'app_verified'; at: number };

interface ChangeLog {
  holder: string | null;
  heldUntil: number;
  changes: SignInMethodChange[];
}

/** Longer than the lag seen in the spike (a few seconds) by a wide margin. */
export const RECENT_MS = 60_000;
/** One request's guard read plus at most two ZITADEL calls of up to 10 s each. */
const LEASE_MS = 30_000;
const CLAIM_TRIES = 20;
const CLAIM_PAUSE_MS = 100;

const EMPTY: ChangeLog = { holder: null, heldUntil: 0, changes: [] };

const nameOf = (zitadelUserId: string) => `users.sign-in-methods:${zitadelUserId}`;

/** The person's methods as the guards and the security section see them. */
export interface SignInMethods {
  hasPassword: boolean;
  authenticatorApp: boolean;
  securityKeys: { id: string; name: string }[];
  passkeys: { id: string; name: string }[];
  otherOneTimeCodes: number;
}

/** ZITADEL's lists with the recent changes applied: removed keys gone; the app as the newest app change says. */
export function withRecentChanges(
  listed: SignInMethods,
  changes: readonly SignInMethodChange[],
): SignInMethods {
  const removed = (kind: SignInMethodChange['kind']) =>
    new Set(changes.flatMap((c) => (c.kind === kind && 'id' in c ? [c.id] : [])));
  const passkeys = removed('passkey_removed');
  const keys = removed('security_key_removed');
  const lastApp = changes
    .filter((c) => c.kind === 'app_removed' || c.kind === 'app_verified')
    .sort((a, b) => a.at - b.at)
    .at(-1);
  return {
    ...listed,
    authenticatorApp:
      lastApp === undefined ? listed.authenticatorApp : lastApp.kind === 'app_verified',
    securityKeys: listed.securityKeys.filter((k) => !keys.has(k.id)),
    passkeys: listed.passkeys.filter((k) => !passkeys.has(k.id)),
  };
}

export class SignInMethodChanges {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  /** The changes of the last minute. */
  async recent(zitadelUserId: string): Promise<SignInMethodChange[]> {
    const result = await this.db.execute<{ cursor: string }>(
      sql`SELECT cursor FROM ops.sync_cursors WHERE name = ${nameOf(zitadelUserId)}`,
    );
    return this.fresh(parse(result.rows[0]?.cursor).changes);
  }

  /** Takes the person's lease, waiting up to about two seconds for another holder. False when it stays busy. */
  async claim(zitadelUserId: string, holder: string): Promise<boolean> {
    for (let attempt = 0; attempt < CLAIM_TRIES; attempt += 1) {
      const won = await this.update(zitadelUserId, (r) => {
        if (r.holder !== null && r.holder !== holder && r.heldUntil > this.now()) return null;
        return { ...r, holder, heldUntil: this.now() + LEASE_MS };
      });
      if (won) return true;
      await new Promise((resolve) => setTimeout(resolve, CLAIM_PAUSE_MS));
    }
    return false;
  }

  /** Records `change` for the holder of the lease; 409 when the lease is no longer theirs. */
  async record(zitadelUserId: string, holder: string, change: SignInMethodChange): Promise<void> {
    const held = await this.update(zitadelUserId, (r) =>
      r.holder === holder && r.heldUntil > this.now()
        ? { ...r, changes: [...r.changes, change] }
        : null,
    );
    if (!held) throw busy();
  }

  /** Records a verified authenticator app. Needs no lease: it can only make the guards count what exists. */
  async recordVerified(zitadelUserId: string): Promise<void> {
    await this.update(zitadelUserId, (r) => ({
      ...r,
      changes: [...r.changes, { kind: 'app_verified', at: this.now() }],
    }));
  }

  /** Takes back a change ZITADEL refused outright, so the method is counted again. */
  async forget(zitadelUserId: string, change: SignInMethodChange): Promise<void> {
    await this.update(zitadelUserId, (r) => ({
      ...r,
      changes: r.changes.filter((c) => JSON.stringify(c) !== JSON.stringify(change)),
    }));
  }

  async release(zitadelUserId: string, holder: string): Promise<void> {
    await this.update(zitadelUserId, (r) =>
      r.holder === holder ? { ...r, holder: null, heldUntil: 0 } : null,
    );
  }

  private fresh(changes: SignInMethodChange[]): SignInMethodChange[] {
    const since = this.now() - RECENT_MS;
    return changes.filter((c) => c.at >= since);
  }

  /** Locks the row, applies `change` (null writes nothing) and says whether it wrote. */
  private async update(
    zitadelUserId: string,
    change: (r: ChangeLog) => ChangeLog | null,
  ): Promise<boolean> {
    const name = nameOf(zitadelUserId);
    return await this.db.transaction(async (tx) => {
      await tx.execute(
        sql`INSERT INTO ops.sync_cursors (name, cursor) VALUES (${name}, ${JSON.stringify(EMPTY)})
            ON CONFLICT (name) DO NOTHING`,
      );
      const result = await tx.execute<{ cursor: string }>(
        sql`SELECT cursor FROM ops.sync_cursors WHERE name = ${name} FOR UPDATE`,
      );
      const current = parse(result.rows[0]?.cursor);
      const next = change({ ...current, changes: this.fresh(current.changes) });
      if (next === null) return false;
      await tx.execute(
        sql`UPDATE ops.sync_cursors SET cursor = ${JSON.stringify(next)}, updated_at = now()
            WHERE name = ${name}`,
      );
      return true;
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
    return {
      holder: typeof value.holder === 'string' ? value.holder : null,
      heldUntil: typeof value.heldUntil === 'number' ? value.heldUntil : 0,
      changes: Array.isArray(value.changes) ? value.changes : [],
    };
  } catch {
    return EMPTY;
  }
}
