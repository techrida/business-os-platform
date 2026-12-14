import type { RevokeOthersResult, SessionDto, SignInDto } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db } from '../../platform/db/db.module';
import { SessionDirectory } from './session-directory';

@Injectable()
export class MySessionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly directory: SessionDirectory,
    private readonly audit: AuditService,
  ) {}

  list(_currentRef: string | undefined): Promise<SessionDto[]> {
    throw new Error('not implemented');
  }

  revoke(_ref: string, _currentRef: string | undefined): Promise<void> {
    throw new Error('not implemented');
  }

  revokeOthers(_currentRef: string | undefined): Promise<RevokeOthersResult> {
    throw new Error('not implemented');
  }

  signIns(): Promise<SignInDto[]> {
    throw new Error('not implemented');
  }

  recordSignIn(_body: unknown): Promise<void> {
    throw new Error('not implemented');
  }
}
