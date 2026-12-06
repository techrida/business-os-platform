// Item categories (P7 S20): tenant-wide groups of items, nested by parent. Retired, never deleted.
import type {
  CatalogCategoryView,
  CreateCatalogCategoryBody,
  ListCatalogCategoriesQuery,
  UpdateCatalogCategoryBody,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db } from '../../platform/db/db.module';
import { CatalogueCaller } from './catalogue.caller';

@Injectable()
export class CatalogueCategoriesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: CatalogueCaller,
    private readonly audit: AuditService,
  ) {}

  list(_query: ListCatalogCategoriesQuery): Promise<CatalogCategoryView[]> {
    throw new Error('not implemented');
  }

  create(_body: CreateCatalogCategoryBody, _key: string): Promise<CatalogCategoryView> {
    throw new Error('not implemented');
  }

  update(
    _id: string,
    _body: UpdateCatalogCategoryBody,
    _key: string,
  ): Promise<CatalogCategoryView> {
    throw new Error('not implemented');
  }
}
