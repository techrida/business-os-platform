// HTTP routes of the customer portal's quote requests (0984). Each route carries its permission; the service
// refuses any non-customer caller before reading anything. The portal never sends a rate.
import {
  CreateQuoteRequestBodySchema,
  UpdateQuoteRequestBodySchema,
  type PortalQuoteRequest,
  type PortalQuoteRequestCatalogItem,
} from '@bos/contracts';
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';

import { Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { PortalQuoteRequestsService } from './portal-quote-requests.service';

@Controller('v1/portal/quote-requests')
export class PortalQuoteRequestsController {
  constructor(private readonly requests: PortalQuoteRequestsService) {}

  /** 200 with the items this customer may request (empty until staff pick items). */
  @Get('catalog')
  @Can('portal.quotation.read')
  catalog(): Promise<PortalQuoteRequestCatalogItem[]> {
    return this.requests.catalog();
  }

  /** 200 with the customer's submitted requests, newest first. */
  @Get()
  @Can('portal.quotation.read')
  list(): Promise<PortalQuoteRequest[]> {
    return this.requests.list();
  }

  /** 201 with the saved request. No PDF is generated. */
  @Post()
  @HttpCode(201)
  @Can('portal.quotation.respond')
  create(@Body() raw: unknown): Promise<PortalQuoteRequest> {
    return this.requests.create(parseOr400(CreateQuoteRequestBodySchema, raw));
  }

  /** 200 with one of the caller's own requests (closed ones too, for the read-only screen). */
  @Get(':id')
  @Can('portal.quotation.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<PortalQuoteRequest> {
    return this.requests.get(id);
  }

  /** 200 with the updated open request; 409 once it is converted or dismissed. */
  @Patch(':id')
  @Can('portal.quotation.respond')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() raw: unknown,
  ): Promise<PortalQuoteRequest> {
    return this.requests.update(id, parseOr400(UpdateQuoteRequestBodySchema, raw));
  }
}
