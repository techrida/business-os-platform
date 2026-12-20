// HTTP routes of the unified parties kernel. Thin on purpose: validation here, every rule in the services.
// Read routes carry @Can('partners.read'); write routes are @AnyAuthenticated because R-3 opens each role to its
// own role owner (customer.write / vendor.write / partners.write) and the service checks the record.
import {
  AddPartyRoleBodySchema,
  CreatePartyContactBodySchema,
  UpdatePartyBodySchema,
  UpdatePartyContactBodySchema,
  type PartyContactDto,
  type PartyDto,
  type PartyReadinessDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';

import { AnyAuthenticated, Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { PartyContactsService } from './party-contacts.service';
import { PartyReadinessService } from './party-readiness.service';
import { PartyRolesService } from './party-roles.service';
import { PartiesService } from './parties.service';
import {
  ListPartiesQuerySchema,
  PartyReadinessQuerySchema,
  RemovePartyContactBodySchema,
  parseCreatePartyBody,
  type PartyList,
} from './parties.types';

@Controller('v1/parties')
export class PartiesController {
  constructor(
    private readonly parties: PartiesService,
    private readonly partyRoles: PartyRolesService,
    private readonly partyContacts: PartyContactsService,
    private readonly partyReadiness: PartyReadinessService,
  ) {}

  /** 200 with `{ items, total }`: organizations without their contacts, filterable by role/incomplete/search. */
  @Get()
  @Can('partners.read')
  list(@Query() query: Record<string, unknown>): Promise<PartyList> {
    return this.parties.list(parseOr400(ListPartiesQuerySchema, query));
  }

  /** 201 with the new PartyDto (roles, aliases, first contact). */
  @Post()
  @AnyAuthenticated()
  create(@Body() body: unknown): Promise<PartyDto> {
    return this.parties.create(parseCreatePartyBody(body));
  }

  /** 200 with the detailed PartyDto: roles, aliases and live contacts with phones and emails. */
  @Get(':id')
  @Can('partners.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<PartyDto> {
    return this.parties.get(id);
  }

  /** 200 with the updated PartyDto. 409 for a stale `expectedVersion` or a taken PAN/VAT. */
  @Patch(':id')
  @AnyAuthenticated()
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<PartyDto> {
    const parsed = parseOr400(UpdatePartyBodySchema, body);
    const { expectedVersion, ...fields } = parsed;
    return this.parties.update(id, expectedVersion, fields);
  }

  /** 200 with the updated PartyDto after attaching a role (R-3: role owner permission). */
  @Post(':id/roles')
  @HttpCode(200)
  @AnyAuthenticated()
  attachRole(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<PartyDto> {
    const parsed = parseOr400(AddPartyRoleBodySchema, body);
    return this.partyRoles.attachRole(id, parsed.role);
  }

  /** 200 with the live contacts of the party, primary first. */
  @Get(':id/contacts')
  @Can('partners.read')
  listContacts(@Param('id', ParseUUIDPipe) id: string): Promise<PartyContactDto[]> {
    return this.partyContacts.list(id);
  }

  /** 201 with the new PartyContactDto. */
  @Post(':id/contacts')
  @AnyAuthenticated()
  createContact(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PartyContactDto> {
    return this.partyContacts.create(id, parseOr400(CreatePartyContactBodySchema, body));
  }

  /** 200 with the changed PartyContactDto. `phones` and `emails` replace their lists. */
  @Patch(':id/contacts/:contactId')
  @AnyAuthenticated()
  updateContact(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('contactId', ParseUUIDPipe) contactId: string,
    @Body() body: unknown,
  ): Promise<PartyContactDto> {
    return this.partyContacts.update(id, contactId, parseOr400(UpdatePartyContactBodySchema, body));
  }

  /** 204. Refused (409 `last_contact`) when it is the party's last live contact (Q-2). */
  @Delete(':id/contacts/:contactId')
  @HttpCode(204)
  @AnyAuthenticated()
  removeContact(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('contactId', ParseUUIDPipe) contactId: string,
    @Body() body: unknown,
  ): Promise<void> {
    return this.partyContacts.remove(id, contactId, parseOr400(RemovePartyContactBodySchema, body));
  }

  /** 200 with one action's readiness (when `action` is given) or every action's readiness (Q-5). */
  @Get(':id/readiness')
  @Can('partners.read')
  getReadiness(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: Record<string, unknown>,
  ): Promise<PartyReadinessDto | PartyReadinessDto[]> {
    const parsed = parseOr400(PartyReadinessQuerySchema, query);
    return parsed.action === undefined
      ? this.partyReadiness.readiness(id)
      : this.partyReadiness.readiness(id, parsed.action);
  }
}
