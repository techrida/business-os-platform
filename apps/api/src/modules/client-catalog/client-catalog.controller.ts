// HTTP routes of Client access items (0984): which catalogue items each client sees in the portal.
import {
  ClientCatalogQuerySchema,
  type ClientCatalogResponse,
  UpdateClientCatalogBodySchema,
} from '@bos/contracts';
import { Body, Controller, Get, Put, Query } from '@nestjs/common';

import { Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { ClientCatalogService } from './client-catalog.service';

@Controller('v1/settings/client-catalog')
export class ClientCatalogController {
  constructor(private readonly catalog: ClientCatalogService) {}

  /** 200 with every active sellable item split into `available` and `visible` for the selected scope. */
  @Get()
  @Can('catalogue.read')
  get(@Query() raw: unknown): Promise<ClientCatalogResponse> {
    return this.catalog.get(parseOr400(ClientCatalogQuerySchema, raw));
  }

  /** 200 with the saved split. Without customerId (or with null) replaces the organisation default. */
  @Put()
  @Can('catalogue.write')
  update(@Body() raw: unknown): Promise<ClientCatalogResponse> {
    return this.catalog.update(parseOr400(UpdateClientCatalogBodySchema, raw));
  }
}
