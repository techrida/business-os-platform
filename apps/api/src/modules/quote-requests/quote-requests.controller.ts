// HTTP routes of incoming quote requests for staff (0984). Staff with quotation read view them; quotation draft
// dismisses or links one to a quotation.
import {
  MarkQuoteRequestConvertedBodySchema,
  type QuoteRequestDetail,
  type QuoteRequestListItem,
} from '@bos/contracts';
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';

import { Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { StaffQuoteRequestsService } from './staff-quote-requests.service';

@Controller('v1/quote-requests')
export class QuoteRequestsController {
  constructor(private readonly requests: StaffQuoteRequestsService) {}

  /** 200 with requested first, then newest. */
  @Get()
  @Can('quotation.read')
  list(): Promise<QuoteRequestListItem[]> {
    return this.requests.list();
  }

  /** 200 with the request and its lines. 404 for another entity's or an unknown id. */
  @Get(':id')
  @Can('quotation.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<QuoteRequestDetail> {
    return this.requests.get(id);
  }

  /** 200 with the dismissed request. 409 when it is no longer open. */
  @Post(':id/dismiss')
  @HttpCode(200)
  @Can('quotation.draft')
  dismiss(@Param('id', ParseUUIDPipe) id: string): Promise<QuoteRequestDetail> {
    return this.requests.dismiss(id);
  }

  /** 200 with the converted request. 409 when it is no longer open, 404 for an unknown quotation. */
  @Post(':id/mark-converted')
  @HttpCode(200)
  @Can('quotation.draft')
  markConverted(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() raw: unknown,
  ): Promise<QuoteRequestDetail> {
    return this.requests.markConverted(id, parseOr400(MarkQuoteRequestConvertedBodySchema, raw));
  }
}
