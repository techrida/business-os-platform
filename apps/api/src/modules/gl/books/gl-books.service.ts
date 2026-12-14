import type {
  GlBooksDto,
  GlExceptionListQuery,
  IgnoreExceptionBody,
  OpenBooksBody,
  PostingExceptionDto,
  PostingRunDetailDto,
  PostingRunDto,
  PostingRunQuery,
  RecordSignoffBody,
  TieOutDto,
  TieOutQuery,
  UpdateGlBooksBody,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';
import { GlPosterService } from '../engine/gl-poster.service';
import { ExampleConfigRegistry } from '../engine/example-config.registry';
import { GlTieOutService } from './gl-tie-out.service';
import { GlRebuildService } from './gl-rebuild.service';
import { GlBooksCaller } from './gl-books.caller';

export { GL_BOOKS_ERROR_CODES, GlBooksError } from './gl-books.errors';

@Injectable()
export class GlBooksService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlBooksCaller,
    private readonly audit: AuditService,
    private readonly poster: GlPosterService,
    private readonly rebuild: GlRebuildService,
    private readonly examples: ExampleConfigRegistry,
    private readonly tieOuts: GlTieOutService,
  ) {}

  get(): Promise<GlBooksDto> {
    throw new Error('not implemented');
  }

  update(body: UpdateGlBooksBody, key: string): Promise<GlBooksDto> {
    throw new Error('not implemented');
  }

  startTrial(body: { expectedVersion: number }, key: string): Promise<GlBooksDto> {
    throw new Error('not implemented');
  }

  startRebuild(body: { expectedVersion: number }, key: string): Promise<PostingRunDto> {
    throw new Error('not implemented');
  }

  open(body: OpenBooksBody, key: string): Promise<PostingRunDto> {
    throw new Error('not implemented');
  }

  listRuns(query: { limit: number; offset: number }): Promise<{ items: PostingRunDto[]; total: number }> {
    throw new Error('not implemented');
  }

  getRun(id: string, query: PostingRunQuery): Promise<PostingRunDetailDto> {
    throw new Error('not implemented');
  }

  tieOutsNow(query: TieOutQuery): Promise<TieOutDto[]> {
    throw new Error('not implemented');
  }

  private command<T>(
    name: string,
    key: string,
    body: unknown,
    status: number,
    work: (tx: DbTransaction, scope: TxScope, actor: Actor) => Promise<T>,
  ): Promise<T> {
    throw new Error('not implemented');
  }
}
