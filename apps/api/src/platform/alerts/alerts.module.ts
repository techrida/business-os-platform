// Operator alerts for both processes: AlertsService.raise, its Valkey store, the Discord sender and the sent counter.
// TenantRunner, CoreConfig and MetricsService come from global modules. No controllers: the worker imports this.
import { Module } from '@nestjs/common';

import { assertPublicHttpsUrl } from '../net/outbound-url.guard';
import { postJsonPinned } from '../net/pinned-https';
import { AlertsMetrics } from './alerts.metrics';
import { AlertsService } from './alerts.service';
import { AlertsStore } from './alerts.store';
import { DISCORD_OUTBOUND, type DiscordOutbound, DiscordSender } from './discord.sender';

const outbound: DiscordOutbound = { guard: assertPublicHttpsUrl, post: postJsonPinned };

@Module({
  providers: [
    AlertsStore,
    AlertsMetrics,
    { provide: DISCORD_OUTBOUND, useValue: outbound },
    DiscordSender,
    AlertsService,
  ],
  exports: [AlertsService, AlertsStore, AlertsMetrics],
})
export class AlertsModule {}
