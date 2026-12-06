// POST /v1/integrations/inbound/:adapterKey/:connectionId: messages an outside system sends us. @Public because the
// provider holds no user token; the adapter's own signature check is the authentication. Nothing about the caller is
// trusted until verify returns a message.
import {
  BadRequestException,
  Controller,
  HttpCode,
  Param,
  NotFoundException,
  ParseUUIDPipe,
  Post,
  type RawBodyRequest,
  Req,
} from '@nestjs/common';
import type { IncomingMessage } from 'node:http';

import { Public } from '../auth/public.decorator';
import { runWithTenantScope } from '../db/tenant-scope';
import { AdapterRegistry } from './adapter-registry';
import { InboundOwnerLookup } from './inbound-owner.lookup';
import { IntegrationsService } from './integrations.service';

type HookRequest = RawBodyRequest<IncomingMessage & { body?: unknown }>;

const notFound = () => new NotFoundException({ code: 'not_found', message: 'Not found' });

@Controller('v1/integrations')
export class IntegrationsInboundController {
  constructor(
    private readonly registry: AdapterRegistry,
    private readonly owners: InboundOwnerLookup,
    private readonly integrations: IntegrationsService,
  ) {}

  @Public()
  @Post('inbound/:adapterKey/:connectionId')
  @HttpCode(204)
  async receive(
    @Param('adapterKey') adapterKey: string,
    @Param('connectionId', ParseUUIDPipe) connectionId: string,
    @Req() req: HookRequest,
  ): Promise<void> {
    const adapter = this.registry.get(adapterKey);
    if (adapter?.inbound === undefined) throw notFound();
    const rawBody = req.rawBody;
    if (!rawBody) throw new BadRequestException('Webhook body is missing');
    const owner = await this.owners.find(connectionId, adapter.key);
    if (owner === null) throw notFound();
    // Node lower-cases header names.
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === 'string') headers[name] = value;
    }
    await runWithTenantScope(owner.tenantId, () =>
      this.integrations.receiveInbound(owner, adapter, connectionId, { headers, rawBody }),
    );
  }
}
