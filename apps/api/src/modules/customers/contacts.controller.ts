// HTTP routes that change one contact of a customer (edit, remove) and the customer's reminder opt-out (C31). Thin on
// purpose: validation here, every rule in CustomerContactsService. The opt-out is @AnyAuthenticated because two
// permissions open it (settings.finance.write or customers.credit_limit.write); the service checks both.
import {
  RemoveContactBodySchema,
  SetRemindersOptOutBodySchema,
  UpdateContactBodySchema,
  type ContactDto,
  type RemindersOptOutDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';

import { AnyAuthenticated, Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { CustomerContactsService } from './contacts.service';

@Controller('v1/customers')
export class CustomerContactsController {
  constructor(private readonly contacts: CustomerContactsService) {}

  /** 200 with the changed ContactDto. Only the sent fields change; `phones` replaces the list. */
  @Patch(':id/contacts/:contactId')
  @Can('customer.write')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('contactId', ParseUUIDPipe) contactId: string,
    @Body() body: unknown,
  ): Promise<ContactDto> {
    return this.contacts.update(id, contactId, parseOr400(UpdateContactBodySchema, body));
  }

  /** 204. The contact leaves the customer's list; its row stays for the records that name it. */
  @Post(':id/contacts/:contactId/remove')
  @HttpCode(204)
  @Can('customer.write')
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('contactId', ParseUUIDPipe) contactId: string,
    @Body() body: unknown,
  ): Promise<void> {
    return this.contacts.remove(id, contactId, parseOr400(RemoveContactBodySchema, body));
  }

  /** 200 with the stored opt-out and its reason. */
  @Put(':id/reminders-opt-out')
  @AnyAuthenticated()
  setRemindersOptOut(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<RemindersOptOutDto> {
    return this.contacts.setRemindersOptOut(id, parseOr400(SetRemindersOptOutBodySchema, body));
  }
}
