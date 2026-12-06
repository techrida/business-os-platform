// Review templates and their versions (P7 unit H24, section 8c). Bodies arrive in step 9.
import type {
  CreatePerformanceTemplateBody,
  PeopleVersionBodySchema,
  PerformanceTemplateDto,
  SavePerformanceTemplateVersionBody,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';

import { DB, type Db } from '../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../platform/db/tx';
import { PerformanceCaller } from './performance.caller';

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

@Injectable()
export class PerformanceTemplatesService {
  constructor(
    @Inject(DB) readonly db: Db,
    readonly caller: PerformanceCaller,
  ) {}

  list(): Promise<PerformanceTemplateDto[]> {
    throw new Error('not implemented');
  }

  create(_body: CreatePerformanceTemplateBody): Promise<PerformanceTemplateDto> {
    throw new Error('not implemented');
  }

  saveVersion(
    _templateId: string,
    _body: SavePerformanceTemplateVersionBody,
  ): Promise<PerformanceTemplateDto> {
    throw new Error('not implemented');
  }

  publish(
    _templateId: string,
    _versionId: string,
    _body: PeopleVersionBody,
  ): Promise<PerformanceTemplateDto> {
    throw new Error('not implemented');
  }

  loadDto(_tx: DbTransaction, _scope: TxScope, _templateId: string): Promise<PerformanceTemplateDto> {
    throw new Error('not implemented');
  }
}