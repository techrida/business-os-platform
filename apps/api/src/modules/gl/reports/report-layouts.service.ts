import type {
  CreateReportLayoutBody,
  ReportLayoutDetailDto,
  ReportLayoutDto,
  ReportLayoutListQuery,
  SaveReportLayoutBody,
  VersionBody,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { ExampleConfigSource } from '../engine/example-config.registry';
import { GlJournalsCaller } from '../journals/gl-journals.caller';

@Injectable()
export class ReportLayoutsService {
  constructor(@Inject(DB) _db: Db, _caller: GlJournalsCaller, _audit: AuditService) {}

  list(_query: ReportLayoutListQuery): Promise<ReportLayoutDto[]> {
    throw new Error('not implemented');
  }

  detail(_id: string): Promise<ReportLayoutDetailDto> {
    throw new Error('not implemented');
  }

  create(_body: CreateReportLayoutBody, _key: string): Promise<ReportLayoutDetailDto> {
    throw new Error('not implemented');
  }

  save(_id: string, _body: SaveReportLayoutBody, _key: string): Promise<ReportLayoutDetailDto> {
    throw new Error('not implemented');
  }

  activate(_id: string, _body: VersionBody, _key: string): Promise<ReportLayoutDto> {
    throw new Error('not implemented');
  }
}

export const reportLayoutsExampleSource: ExampleConfigSource = {
  table: 'report_layouts',
  area: 'statements',
  countExample(_tx: DbTransaction, _scope: TxScope): Promise<number> {
    throw new Error('not implemented');
  },
  markReviewed(
    _tx: DbTransaction,
    _scope: TxScope,
    _ids: readonly string[],
    _signoffId: string,
  ): Promise<number> {
    throw new Error('not implemented');
  },
};
