// HTTP routes of People retention (P7 unit H05): the status of the six data classes and the run history. The periods
// themselves are saved through PUT /v1/admin/settings/:key.
import type { RetentionRunDto, RetentionStatusDto } from '@bos/contracts';
import { Controller, Get, Inject, Query, Res } from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../platform/authz/decorators';
import { DB, type Db } from '../../platform/db/db.module';
import { RetentionService } from './retention.service';

@Controller('v1/people/retention')
export class PeopleRetentionController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly retention: RetentionService,
  ) {}

  @Get('runs')
  @Can('people.retention.manage')
  runs(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RetentionRunDto[]> {
    void [query, res, this.db, this.retention];
    throw new Error('not implemented');
  }

  @Get('status')
  @Can('people.retention.manage')
  status(): Promise<RetentionStatusDto> {
    throw new Error('not implemented');
  }
}
