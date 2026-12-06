// The global search (NFR-3.8a, unit C06): one statement searches every record type the caller may read.
import type { SearchQuery, SearchResult } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../platform/db/db.module';
import { SearchCaller } from './search.caller';
import type { SearchProvider } from './search-provider';

const TYPE_KEY = /^[a-z][a-z0-9_]{1,39}$/;

@Injectable()
export class SearchService {
  private readonly providers: SearchProvider[] = [];

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: SearchCaller,
  ) {}

  registerProvider(provider: SearchProvider): void {
    if (!TYPE_KEY.test(provider.type)) {
      throw new Error(`search type ${provider.type} is not snake_case`);
    }
    if (this.providers.some((p) => p.type === provider.type)) {
      throw new Error(`search type ${provider.type} registered twice`);
    }
    this.providers.push(provider);
  }

  search(_query: SearchQuery): Promise<SearchResult> {
    throw new Error('not implemented');
  }
}
