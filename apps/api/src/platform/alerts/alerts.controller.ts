// The Settings > Alerts routes (X-G05). Each needs admin.alerts.write, which only the Founder holds by default.
// The webhook is write-only: no route returns it.
import type { AlertSettingsDto, AlertTestResultDto } from '@bos/contracts';
import { Body, Controller, Get, HttpCode, Post, Put } from '@nestjs/common';

import { Can } from '../authz/decorators';
import { requestTx } from '../db/tx';
import { AlertSettingsService } from './alerts-settings.service';

@Controller('v1/admin/alerts')
export class AlertsController {
  constructor(private readonly alerts: AlertSettingsService) {}

  @Get()
  @Can('admin.alerts.write')
  get(): Promise<AlertSettingsDto> {
    const { scope, actor } = requestTx();
    return this.alerts.getSettings(scope, actor);
  }

  @Put()
  @Can('admin.alerts.write')
  update(@Body() body: unknown): Promise<AlertSettingsDto> {
    const { scope, actor } = requestTx();
    return this.alerts.updateSettings(scope, actor, body);
  }

  /** A failed send is a 200 with `ok: false`: the request worked, Discord did not take the message. */
  @Post('test')
  @HttpCode(200)
  @Can('admin.alerts.write')
  test(): Promise<AlertTestResultDto> {
    const { scope, actor } = requestTx();
    return this.alerts.sendTest(scope, actor);
  }
}
