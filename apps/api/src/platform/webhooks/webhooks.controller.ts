// The webhook routes (unit X-S04). Reading needs integrations.webhooks.read, changing needs .write and replaying a
// delivery needs .replay; all Founder-only by default. The service scopes every query to the caller's entity, so
// another tenant's or entity's id answers 404.
import {
  CreateWebhookBodySchema,
  ListWebhookDeliveriesQuerySchema,
  UpdateWebhookBodySchema,
  type WebhookCreatedDto,
  type WebhookDeliveryDto,
  type WebhookSubscriptionDto,
  type WebhookTestResultDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';

import { parseOr400 } from '../../modules/approvals/approvals.controller';
import { requireIdempotencyKey } from '../../modules/customers/customers.types';
import { Can } from '../authz/decorators';
import { WebhooksService } from './webhooks.service';

@Controller('v1/webhooks')
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Get()
  @Can('integrations.webhooks.read')
  async list(): Promise<{ items: WebhookSubscriptionDto[] }> {
    return { items: await this.webhooks.list() };
  }

  @Post()
  @Can('integrations.webhooks.write')
  create(@Body() body: unknown): Promise<WebhookCreatedDto> {
    return this.webhooks.create(parseOr400(CreateWebhookBodySchema, body));
  }

  @Patch(':id')
  @Can('integrations.webhooks.write')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<WebhookSubscriptionDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    return this.webhooks.update(id, parseOr400(UpdateWebhookBodySchema, body), key);
  }

  @Delete(':id')
  @HttpCode(204)
  @Can('integrations.webhooks.write')
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ): Promise<void> {
    await this.webhooks.remove(id, requireIdempotencyKey(idempotencyKey));
  }

  @Post(':id/test')
  @HttpCode(200)
  @Can('integrations.webhooks.write')
  sendTest(@Param('id', ParseUUIDPipe) id: string): Promise<WebhookTestResultDto> {
    return this.webhooks.sendTest(id);
  }

  @Get(':id/deliveries')
  @Can('integrations.webhooks.read')
  listDeliveries(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: unknown,
  ): Promise<{ items: WebhookDeliveryDto[]; total: number }> {
    return this.webhooks.listDeliveries(id, parseOr400(ListWebhookDeliveriesQuerySchema, query));
  }

  @Post('deliveries/:id/replay')
  @HttpCode(201)
  @Can('integrations.webhooks.replay')
  replay(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ): Promise<WebhookDeliveryDto> {
    return this.webhooks.replay(id, requireIdempotencyKey(idempotencyKey));
  }
}
