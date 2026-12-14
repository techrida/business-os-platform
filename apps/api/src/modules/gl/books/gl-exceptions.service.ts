import type {
  GlExceptionListQuery,
  IgnoreExceptionBody,
  PostingExceptionDto,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { GlPosterService } from '../engine/gl-poster.service';
import { GlBooksCaller } from './gl-books.caller';

@Injectable()
export class GlExceptionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlBooksCaller,
    private readonly audit: AuditService,
    private readonly poster: GlPosterService,
  ) {}

  list(query: GlExceptionListQuery): Promise<{ items: PostingExceptionDto[]; total: number }> {
    throw new Error('not implemented');
  }

  retry(id: string, body: { expectedVersion: number }, key: string): Promise<PostingExceptionDto> {
    throw new Error('not implemented');
  }

  ignore(id: string, body: IgnoreExceptionBody, key: string): Promise<PostingExceptionDto> {
    throw new Error('not implemented');
  }
}
