import type { AdviserSignoffDto, RecordSignoffBody } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { ExampleConfigRegistry } from '../engine/example-config.registry';
import { GlBooksCaller } from './gl-books.caller';

@Injectable()
export class AdviserSignoffsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlBooksCaller,
    private readonly audit: AuditService,
    private readonly examples: ExampleConfigRegistry,
  ) {}

  list(): Promise<AdviserSignoffDto[]> {
    throw new Error('not implemented');
  }

  record(body: RecordSignoffBody, key: string): Promise<AdviserSignoffDto> {
    throw new Error('not implemented');
  }
}
