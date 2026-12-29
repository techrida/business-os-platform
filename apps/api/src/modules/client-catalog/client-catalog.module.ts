// Client access items module (0984): the settings screen behind GET/PUT /v1/settings/client-catalog.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { ClientCatalogController } from './client-catalog.controller';
import { ClientCatalogCaller, ClientCatalogService } from './client-catalog.service';
import { CLIENT_CATALOG_STORE, DrizzleClientCatalogStore } from './client-catalog.store';

@Module({
  imports: [AuditModule],
  controllers: [ClientCatalogController],
  providers: [
    ClientCatalogService,
    ClientCatalogCaller,
    DrizzleClientCatalogStore,
    { provide: CLIENT_CATALOG_STORE, useExisting: DrizzleClientCatalogStore },
  ],
  exports: [CLIENT_CATALOG_STORE],
})
export class ClientCatalogModule {}
