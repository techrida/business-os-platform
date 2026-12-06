// `GET /v1/shell`: what the signed-in workspace frame needs (who am I, the company name and logo, the number and date
// settings) in one read instead of three. Any signed-in principal may read it, as `GET /v1/me`, so the route is
// @AnyAuthenticated; the display settings part is answered only to an active staff caller and is null for anyone else.
import type { ShellResponse } from '@bos/contracts';
import { Controller, Get, Header, Inject } from '@nestjs/common';

import { AnyAuthenticated } from '../../platform/authz/decorators';
import { DB, type Db } from '../../platform/db/db.module';
import { SettingsService } from '../../platform/settings/settings.service';

@Controller('v1/shell')
export class ShellController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly settings: SettingsService,
  ) {}

  @Get()
  @AnyAuthenticated()
  @Header('Cache-Control', 'no-store')
  get(): Promise<ShellResponse> {
    throw new Error('not implemented');
  }
}
