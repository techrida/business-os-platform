// `GET /v1/shell`: what the signed-in workspace frame needs (who am I, the company name and logo, the number and date
// settings) in one read instead of three. Any signed-in principal may read it, as `GET /v1/me`, so the route is
// @AnyAuthenticated; the display settings part is answered only to an active staff caller and is null for anyone else.
import type { ShellResponse } from '@bos/contracts';
import { Controller, Get, Header, Inject } from '@nestjs/common';

import { AnyAuthenticated } from '../../platform/authz/decorators';
import { principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { requestTx } from '../../platform/db/tx';
import { readBranding } from '../../platform/settings/company-branding';
import { readDisplaySettings } from '../../platform/settings/document-settings/document-settings.service';
import { SettingsService } from '../../platform/settings/settings.service';
import { readMe } from './me.controller';

@Controller('v1/shell')
export class ShellController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly settings: SettingsService,
  ) {}

  @Get()
  @AnyAuthenticated()
  @Header('Cache-Control', 'no-store')
  async get(): Promise<ShellResponse> {
    const { scope } = requestTx();
    const caller = principal();
    // The rule of `GET /v1/settings/display`: a portal or inactive caller gets null here instead of that route's 403,
    // so they still get their own `me` and `branding`.
    const activeStaff = caller.orgKind === 'staff' && caller.status === 'active';
    const [me, branding, display] = await Promise.all([
      readMe(this.db),
      readBranding(this.db, scope),
      activeStaff ? readDisplaySettings(this.settings, scope) : Promise.resolve(null),
    ]);
    return { me, branding, display };
  }
}
