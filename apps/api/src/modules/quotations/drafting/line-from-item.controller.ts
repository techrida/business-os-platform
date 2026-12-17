// HTTP route that fills a new quotation line from a catalogue item. Thin: parsing here, the rule in line-from-item.ts.
import { LineFromItemQuerySchema, type QuotationLineFromItem } from '@bos/contracts';
import { Controller, Get, Inject, Query } from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { DB, type Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../../platform/db/tx';
import { parseOr400 } from '../../approvals/approvals.controller';
import { DraftingCaller } from './drafting.caller';
import { lineFromItem } from './line-from-item';

@Controller('v1/quotation-lines')
export class LineFromItemController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: DraftingCaller,
  ) {}

  @Get('from-item')
  @Can('quotation.draft')
  fromItem(@Query() query: unknown): Promise<QuotationLineFromItem> {
    const input = parseOr400(LineFromItemQuerySchema, query);
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      (tx) => lineFromItem(tx, scope, principal, input),
      READ_ONLY,
    );
  }
}
