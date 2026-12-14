import { Injectable } from '@nestjs/common';

import { DocumentsService } from '../../../platform/documents/documents.service';
import type { DbTransaction } from '../../../platform/db/tx';
import type { TxScope } from '../../../platform/db/tx';
import type { RetentionHandler } from '../../people-retention/retention.ports';

@Injectable()
export class CheckinPhotoRetentionHandler implements RetentionHandler {
  readonly key = 'attendance.checkin_photo';
  readonly dataClass = 'checkin_photo' as const;

  constructor(private readonly documents: DocumentsService) {}

  purge(_tx: DbTransaction, _scope: TxScope, _cutOff: string): Promise<number> {
    throw new Error('not implemented');
  }
}

@Injectable()
export class CheckinLocationRetentionHandler implements RetentionHandler {
  readonly key = 'attendance.checkin_location';
  readonly dataClass = 'checkin_location' as const;

  purge(_tx: DbTransaction, _scope: TxScope, _cutOff: string): Promise<number> {
    throw new Error('not implemented');
  }
}
