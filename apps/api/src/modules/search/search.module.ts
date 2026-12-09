import { Module } from '@nestjs/common';

import { SearchCaller } from './search.caller';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

/** The global search. Record modules import it and register their provider in onModuleInit. */
@Module({
  controllers: [SearchController],
  providers: [SearchService, SearchCaller],
  exports: [SearchService],
})
export class SearchModule {}
