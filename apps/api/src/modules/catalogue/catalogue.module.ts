// Catalogue (P7 Supply, unit S20): items, categories and dated prices, and the read port other lanes inject. Its items
// join the global search here (unit S25) by registering the `catalog_item` provider.
import { Module, type OnModuleInit } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { SearchModule } from '../search/search.module';
import { SearchService } from '../search/search.service';
import { catalogItemSearchProvider } from './catalog-item.search-provider';
import { CatalogueCaller } from './catalogue.caller';
import { CatalogueCategoriesController } from './catalogue-categories.controller';
import { CatalogueCategoriesService } from './catalogue-categories.service';
import { CatalogueItemsController, CatalogueOptionsController } from './catalogue-items.controller';
import { CatalogueItemsService } from './catalogue-items.service';
import { CATALOGUE_READ_PORT } from './catalogue-read.port';

@Module({
  imports: [SearchModule, AuditModule],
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
  exports: [CATALOGUE_READ_PORT, CatalogueItemsService],
})
export class CatalogueModule implements OnModuleInit {
  constructor(private readonly search: SearchService) {}

  onModuleInit(): void {
    this.search.registerProvider(catalogItemSearchProvider);
  }
}
