import type {
  ProjectProfitabilityDto,
  ProjectProfitabilityExportBody,
  ProjectProfitabilityQuery,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import { ExampleConfigRegistry } from '../engine/example-config.registry';
import { GlPosterService } from '../engine/gl-poster.service';
import { GlJournalsCaller } from '../journals/gl-journals.caller';
import { StatementsService } from './statements.service';

@Injectable()
export class ProjectProfitabilityService {
  constructor(
    @Inject(DB) _db: Db,
    _caller: GlJournalsCaller,
    _statements: StatementsService,
    _poster: GlPosterService,
    _examples: ExampleConfigRegistry,
  ) {}

  async report(_query: ProjectProfitabilityQuery): Promise<ProjectProfitabilityDto> {
    throw new Error('Project profitability report is not implemented yet');
  }

  async exportReport(_body: ProjectProfitabilityExportBody): Promise<ProjectProfitabilityDto> {
    throw new Error('Project profitability export is not implemented yet');
  }
}
