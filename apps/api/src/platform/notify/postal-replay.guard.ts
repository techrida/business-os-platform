// Refuses a replayed Postal bounce webhook (notifications-email#2). Postal signs the body only, so a captured request
// verifies again; the guard remembers the exact bytes for 7 days in Valkey. It fails open: with Valkey away the bounce
// is acted on, because a replay is harmless (bounce.service.ts) and a lost bounce is not.
import { Injectable, type OnApplicationShutdown } from '@nestjs/common';

import { CoreConfig } from '../config/config';

export const POSTAL_REPLAY_TTL_SECONDS = 604_800;

/** `postal-hook:` + sha256 hex of the raw body. Postal signs the body only, so a replay is the same bytes. */
export function postalReplayKey(_rawBody: Buffer): string {
  throw new Error('not implemented');
}

export abstract class PostalReplayGuard {
  /** True the first time these exact bytes arrive (within the TTL). */
  abstract firstSeen(rawBody: Buffer): Promise<boolean>;
  /** Forgets the bytes, so Postal's retry after a failure is acted on. */
  abstract forget(rawBody: Buffer): Promise<void>;
}

@Injectable()
export class ValkeyPostalReplayGuard extends PostalReplayGuard implements OnApplicationShutdown {
  constructor(_config: CoreConfig) {
    super();
  }

  firstSeen(_rawBody: Buffer): Promise<boolean> {
    throw new Error('not implemented');
  }

  forget(_rawBody: Buffer): Promise<void> {
    throw new Error('not implemented');
  }

  onApplicationShutdown(): void {
    throw new Error('not implemented');
  }
}
