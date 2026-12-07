// HTTP routes for payment reminders (unit C25, US-310), beside the receivables reads (apps/workspace calls
// /v1/receivables/*). Thin on purpose: parsing here, every rule in RemindersService. The log needs `ar.read` like the
// other receivables reads, the manual send `receivables.reminder.send` (Finance and the Accountant), and the email
// preview `settings.finance.write` (the people who edit the rules). The service checks the invoice and answers 404 for
// another entity's id.
import {
  type InvoiceReminderDto,
  type ReminderPreview,
  SendReminderBodySchema,
} from '@bos/contracts';
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post } from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { ReceivablesCaller } from '../receivables.controller';
import { RemindersService } from './reminders.service';

@Controller('v1/receivables')
export class RemindersController {
  constructor(
    private readonly reminders: RemindersService,
    private readonly caller: ReceivablesCaller,
  ) {}

  /** 200 with the invoice's reminders, newest first. 404 outside the entity. */
  @Get('invoices/:id/reminders')
  @Can('ar.read')
  list(@Param('id', ParseUUIDPipe) id: string): Promise<InvoiceReminderDto[]> {
    const { scope, actor } = this.caller.current();
    return this.reminders.list(scope, actor, id);
  }

  /**
   * 201 with the reminder. 400 for a bad body or a missing key; 404 outside the entity; 409 invoice_not_open,
   * reminders_switched_off, invoice_on_hold, customer_opted_out or no_reminder_recipient.
   */
  @Post('invoices/:id/reminders')
  @Can('receivables.reminder.send')
  send(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<InvoiceReminderDto> {
    const key = requireIdempotencyKey(idempotencyKey);
    const { scope, actor } = this.caller.current();
    return this.reminders.send(scope, actor, id, parseOr400(SendReminderBodySchema, body), key);
  }

  /** 200 with the reminder email rendered from sample data, and whether reminder emails are switched on. */
  @Get('reminders/preview')
  @Can('settings.finance.write')
  preview(): Promise<ReminderPreview> {
    const { scope, actor } = this.caller.current();
    return this.reminders.preview(scope, actor);
  }
}
