import { Module } from '@nestjs/common';

import { AuditModule } from '../audit/audit.module';
import { assertPublicHttpsUrl } from '../net/outbound-url.guard';
import { postJsonPinned } from '../net/pinned-https';
import { SettingsModule } from '../settings/settings.module';
import { AlertSettingsService } from './alerts-settings.service';
import { AlertsController } from './alerts.controller';
import { DISCORD_OUTBOUND, DiscordSender } from './discord.sender';

// The Settings > Alerts routes. Kept apart from AlertsModule (X-G04) so these routes do not pull in the alert store:
// they need only the settings, the audit trail and the Discord sender. (X-G14 does import AlertsModule in the API
// process, from TelemetryModule, for the errors.rate alerter, because the API is where the 500s happen.)
@Module({
  imports: [SettingsModule, AuditModule],
  controllers: [AlertsController],
  providers: [
    { provide: DISCORD_OUTBOUND, useValue: { guard: assertPublicHttpsUrl, post: postJsonPinned } },
    DiscordSender,
    AlertSettingsService,
  ],
})
export class AlertsHttpModule {}
