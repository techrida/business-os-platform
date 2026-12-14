import { Injectable, type OnApplicationShutdown } from '@nestjs/common';

import type { CoreConfig } from '../../platform/config/config';

export interface IndexedSession {
  app: 'workspace' | 'portal';
  ref: string;
  member: string;
}

export abstract class SessionDirectory {
  abstract liveSessions(zitadelUserId: string): Promise<IndexedSession[]>;
  abstract secondsLeft(session: IndexedSession): Promise<number>;
  abstract revoke(zitadelUserId: string, session: IndexedSession, seconds: number): Promise<void>;
}

@Injectable()
export class ValkeySessionDirectory extends SessionDirectory implements OnApplicationShutdown {
  constructor(_config: CoreConfig) {
    super();
  }

  liveSessions(_zitadelUserId: string): Promise<IndexedSession[]> {
    throw new Error('not implemented');
  }

  secondsLeft(_session: IndexedSession): Promise<number> {
    throw new Error('not implemented');
  }

  revoke(_zitadelUserId: string, _session: IndexedSession, _seconds: number): Promise<void> {
    throw new Error('not implemented');
  }

  onApplicationShutdown(): void {}
}
