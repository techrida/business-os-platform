// GET /v1/search (unit C06). Any signed-in staff user; each record type shows only with its read permission.
import { MIN_SEARCH_LENGTH, SearchQuerySchema, type SearchResult } from '@bos/contracts';
import { Controller, Get, Query } from '@nestjs/common';

import { AnyAuthenticated } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { searchTooShort } from './search.rules';
import { SearchService } from './search.service';

@Controller('v1/search')
export class SearchController {
  constructor(private readonly service: SearchService) {}

  /** 200 grouped hits; 400 search_too_short under 2 characters (checked before the schema); 403 for a portal user. */
  @Get()
  @AnyAuthenticated()
  search(@Query() raw: unknown): Promise<SearchResult> {
    const value = (raw as { q?: unknown } | undefined)?.q;
    const q = typeof value === 'string' ? value.trim() : '';
    if (q.length < MIN_SEARCH_LENGTH) throw searchTooShort();
    return this.service.search(parseOr400(SearchQuerySchema, raw));
  }
}
