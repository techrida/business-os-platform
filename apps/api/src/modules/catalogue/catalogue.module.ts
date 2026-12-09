// Catalogue (P7 Supply, unit S20): items, categories and dated prices, and the read port other lanes inject.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { CatalogueCaller } from './catalogue.caller';
import { CatalogueCategoriesController } from './catalogue-categories.controller';
import { CatalogueCategoriesService } from './catalogue-categories.service';
import { CatalogueItemsController, CatalogueOptionsController } from './catalogue-items.controller';
import { CatalogueItemsService } from './catalogue-items.service';
import { CATALOGUE_READ_PORT } from './catalogue-read.port';

@Module({
  imports: [AuditModule],
  controllers: [
    CatalogueItemsController,
    CatalogueOptionsController,
    CatalogueCategoriesController,
  ],
  providers: [
    CatalogueItemsService,
    CatalogueCategoriesService,
    CatalogueCaller,
    { provide: CATALOGUE_READ_PORT, useExisting: CatalogueItemsService },
  ],
  exports: [CATALOGUE_READ_PORT],
})
export class CatalogueModule {}
