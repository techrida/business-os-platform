// The adapter frame's modules (unit X-S06). The core holds the registry and the service and has no controllers, so
// both processes import it; a module that registers an adapter imports it too. TenantRunner, DB, SYSTEM_DB,
// CoreConfig and MetricsService come from global modules.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../audit/audit.module';
import { AdapterRegistry } from './adapter-registry';
import { echoAdapter } from './adapters/echo.adapter';
import { InboundOwnerLookup } from './inbound-owner.lookup';
import { IntegrationSecrets } from './integration-secrets';
import { IntegrationsInboundController } from './integrations-inbound.controller';
import { IntegrationsCaller } from './integrations.caller';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';

/** Both processes: the registry and the service. A module that registers an adapter imports this one. */
@Module({
  imports: [AuditModule],
  providers: [AdapterRegistry, IntegrationSecrets, IntegrationsService],
  exports: [IntegrationsService, AdapterRegistry, IntegrationSecrets],
})
export class IntegrationsCoreModule implements OnModuleInit {
  constructor(private readonly integrations: IntegrationsService) {}

  /** Registers echoAdapter. */
  onModuleInit(): void {
    this.integrations.registerAdapter(echoAdapter);
  }
}

/** API only (registered in app.module.ts by the lead). */
@Module({
  imports: [IntegrationsCoreModule],
  controllers: [IntegrationsController, IntegrationsInboundController],
  providers: [IntegrationsCaller, InboundOwnerLookup],
})
export class IntegrationsModule {}
