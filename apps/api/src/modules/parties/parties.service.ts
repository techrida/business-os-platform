// PartiesService: the unified party organization master (0981) — list/filter/search, detail with roles, aliases
// and contacts, create (with the first contact and role profiles), identity update (R-3), legacy code lookup
// (R-2) and Q-7 near-match lookup. All reads run through withTx(..., READ_ONLY); every write runs through withTx
// so the audit triggers and tenancy scope are set.
import { randomUUID } from 'node:crypto';

import {
  type CreatePartyBody,
  type CreatePartyContactBody,
  type PartyDto,
  type PartyKind,
  type PartyNearMatch,
  type PartyRole,
  type UpdatePartyBody,
  nepalPanProblem,
} from '@bos/contracts';
import {
  organizations,
  parties,
  partyAliases,
  partyContacts,
  partyContactEmails,
  partyContactPhones,
  partyRoles,
} from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import { and, asc, eq, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';

import { AuthzService } from '../../platform/authz/authz.service';
import { can as decide } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { READ_ONLY, withTx, type TxScope } from '../../platform/db/tx';
import { NumberingService } from '../../platform/settings/numbering.service';
import { PartyContactsService } from './party-contacts.service';
import { PartyRolesService } from './party-roles.service';
import { PartiesCaller } from './parties.caller';
import {
  currencyForCountry,
  emailDomainOf,
  escapeLike,
  kindCountryProblem,
  kindForCountry,
  normalizePan,
  normalizePartyName,
  nextPartyUpdatedAt,
  partyVersion,
  sortPartyRoles,
} from './parties.normalize';
import {
  assertPartyStaff,
  isUnique,
  loadPartyAliases,
  loadPartyRoles,
  loadPartyRow,
  partyNotFound,
  partyPanIndex,
  roleWritePermission,
  toPartyDto,
  type PartyQuery,
} from './parties.shared';
import {
  PARTIES_CLOCK,
  PARTY_SERIES,
  type ListPartiesQuery,
  type PartyList,
} from './parties.types';

/** The normalised legal name computed by Postgres for Q-7 similar-name matching (ASCII company form words). */
const normalizedLegalNameExpr = sql<string>`lower(btrim(regexp_replace(regexp_replace(regexp_replace(${parties.legalName}, '[^[:alnum:]]+', ' ', 'g'), '\\m(pvt|ltd|private|limited|co|company|inc|llc)\\M', ' ', 'gi'), ' +', ' ', 'g')))`;

const PAN_FORMAT = /^[A-Z0-9-]{5,20}$/;

/** Q-6: a party is incomplete when it lacks a live contact, an email, a phone, an address or a valid domestic PAN. */
function incompleteCondition(): SQL {
  const liveContact = sql`EXISTS (SELECT 1 FROM ${partyContacts} pc WHERE pc.tenant_id = ${parties.tenantId} AND pc.party_id = ${parties.id} AND pc.removed_at IS NULL)`;
  const email = sql`EXISTS (SELECT 1 FROM ${partyContacts} pc WHERE pc.tenant_id = ${parties.tenantId} AND pc.party_id = ${parties.id} AND pc.removed_at IS NULL AND pc.email_norm IS NOT NULL)`;
  const phone = sql`EXISTS (SELECT 1 FROM ${partyContacts} pc JOIN ${partyContactPhones} ph ON ph.tenant_id = pc.tenant_id AND ph.contact_id = pc.id WHERE pc.tenant_id = ${parties.tenantId} AND pc.party_id = ${parties.id} AND pc.removed_at IS NULL)`;
  const address = sql`(${parties.addressLine} IS NOT NULL AND ${parties.addressCity} IS NOT NULL)`;
  const pan = sql`(${parties.country} <> 'NP' OR (${parties.panVatNo} IS NOT NULL AND ${parties.panVatNo} ~ '^[0-9]{9}$'))`;
  return sql`NOT (${liveContact} AND ${email} AND ${phone} AND ${address} AND ${pan})`;
}

function roleCondition(roles: readonly PartyRole[] | undefined): SQL | undefined {
  if (roles === undefined || roles.length === 0) return undefined;
  return sql`EXISTS (SELECT 1 FROM ${partyRoles} pr WHERE pr.tenant_id = ${parties.tenantId} AND pr.party_id = ${parties.id} AND pr.role IN (${sql.join(
    roles.map((role) => sql`${role}`),
    sql`, `,
  )}))`;
}

function searchCondition(q: string): SQL {
  const pattern = `%${escapeLike(q)}%`;
  const aliasMatch = sql`EXISTS (SELECT 1 FROM ${partyAliases} pa WHERE pa.tenant_id = ${parties.tenantId} AND pa.party_id = ${parties.id} AND pa.code ILIKE ${pattern})`;
  return sql`(${parties.legalName} ILIKE ${pattern} OR ${parties.code} ILIKE ${pattern} OR ${parties.panVatNo} ILIKE ${pattern} OR ${aliasMatch})`;
}

function listWhere(
  tenantId: string,
  query: ListPartiesQuery,
  principal: Principal,
): SQL | undefined {
  const incomplete = query.incomplete === undefined ? undefined : incompleteCondition();
  return and(
    eq(parties.tenantId, tenantId),
    principal.orgKind === 'staff' ? undefined : eq(parties.id, principal.partyId ?? ''),
    query.role === undefined ? undefined : roleCondition(query.role),
    incomplete === undefined
      ? undefined
      : query.incomplete === true
        ? incomplete
        : sql`NOT (${incomplete})`,
    query.q === undefined ? undefined : searchCondition(query.q),
  );
}

@Injectable()
export class PartiesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly numbering: NumberingService,
    private readonly authz: AuthzService,
    private readonly caller: PartiesCaller,
    private readonly roles: PartyRolesService,
    private readonly contacts: PartyContactsService,
    @Optional() @Inject(PARTIES_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  /** GET /v1/parties: page of organizations without their contacts, plus the full count. */
  async list(query: ListPartiesQuery): Promise<PartyList> {
    const { scope, actor, principal } = this.caller.current();
    this.authz.assert('partners.read');
    if (principal.orgKind !== 'staff' && (principal.partyId === null || principal.partyId === '')) {
      return { items: [], total: 0 };
    }
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const tenantId = scope.tenantId;
        const where = listWhere(tenantId, query, principal);
        const rows = await tx
          .select()
          .from(parties)
          .where(where)
          .orderBy(asc(parties.legalName), asc(parties.id))
          .limit(query.limit)
          .offset(query.offset);
        const [countRow] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(parties)
          .where(where);
        const ids = rows.map((row) => row.id);
        const [roleMap, aliasMap] = await Promise.all([
          loadPartyRoles(tx, tenantId, ids),
          loadPartyAliases(tx, tenantId, ids),
        ]);
        return {
          items: rows.map((row) =>
            toPartyDto(row, roleMap.get(row.id) ?? [], aliasMap.get(row.id) ?? []),
          ),
          total: countRow?.n ?? 0,
        };
      },
      READ_ONLY,
    );
  }

  /** GET /v1/parties/:id: the organization with roles, aliases and its live contacts. */
  async get(id: string): Promise<PartyDto> {
    const { scope, actor, principal } = this.caller.current();
    this.authz.assert('partners.read');
    if (principal.orgKind !== 'staff' && principal.partyId !== id) throw partyNotFound();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const party = await this.loadParty(tx, scope.tenantId, id, true);
        if (party === null) throw partyNotFound();
        return party;
      },
      READ_ONLY,
    );
  }

  /** The party DTO for another service or test; null when missing or another tenant's. */
  async loadParty(
    q: PartyQuery,
    tenantId: string,
    partyId: string,
    withContacts = true,
  ): Promise<PartyDto | null> {
    const row = await loadPartyRow(q, tenantId, partyId);
    if (row === undefined) return null;
    const [roleMap, aliasMap] = await Promise.all([
      loadPartyRoles(q, tenantId, [partyId]),
      loadPartyAliases(q, tenantId, [partyId]),
    ]);
    const roles = roleMap.get(partyId) ?? [];
    const aliases = aliasMap.get(partyId) ?? [];
    if (!withContacts) return toPartyDto(row, roles, aliases);
    const contacts = await this.contacts.contactsOf(q, tenantId, partyId);
    return toPartyDto(row, roles, aliases, contacts);
  }

  /** POST /v1/parties: the organization, its initial role(s) and its first contact, in one transaction. */
  async create(body: CreatePartyBody): Promise<PartyDto> {
    const { scope, actor, principal } = this.caller.current();
    assertPartyStaff(principal);
    const roleList = sortPartyRoles(body.roles);
    if (roleList.length === 0) {
      throw new BadRequestException({
        code: 'bad_request',
        message: 'Choose at least one role (customer, vendor or partner)',
        fieldErrors: { roles: 'Choose at least one role' },
      });
    }
    for (const role of roleList) this.authz.assert(roleWritePermission(role));
    const now = this.clock();
    return withTx(this.db, scope, actor, (tx) =>
      this.createInTx(tx, scope, { userId: principal.userId }, body, now),
    );
  }

  /**
   * The create inside the caller's transaction. No permission check and no idempotency: the caller decides who
   * may write. Derives kind/currency/contact defaults (Q-3/Q-4), issues the neutral PTY number, attaches each role
   * (which creates the slim customers/vendors profile row) and writes the first contact as primary.
   */
  async createInTx(
    tx: DbTransaction,
    scope: TxScope,
    actor: { userId: string },
    body: CreatePartyBody,
    now: Date,
  ): Promise<PartyDto> {
    const roleList = sortPartyRoles(body.roles);
    if (roleList.length === 0) {
      throw new BadRequestException('Choose at least one role (customer, vendor or partner)');
    }
    const legalName = body.legalName.trim();
    if (legalName === '') {
      throw new BadRequestException({
        code: 'bad_request',
        message: 'Enter the organization legal name',
        fieldErrors: { legalName: 'Enter the organization legal name' },
      });
    }
    const contactName = body.contact.fullName.trim();
    if (contactName === '') {
      throw new BadRequestException({
        code: 'bad_request',
        message: 'Add a contact with a name',
        fieldErrors: { contact: 'Add a contact with a name' },
      });
    }

    const country = body.country;
    const kind: PartyKind = body.kind ?? kindForCountry(country);
    const kindProblem = kindCountryProblem(kind, country);
    if (kindProblem !== null) {
      throw new BadRequestException({
        code: 'bad_request',
        message: kindProblem,
        fieldErrors: { kind: kindProblem },
      });
    }
    const defaultCurrency = body.defaultCurrency ?? currencyForCountry(country);

    const addressLine = body.addressLine ?? null;
    const addressCity = body.addressCity ?? null;
    if ((addressLine === null) !== (addressCity === null)) {
      throw new BadRequestException({
        code: 'bad_request',
        message: 'give both address line and address city, or neither',
      });
    }

    const pan = body.panVatNo === undefined ? null : normalizePan(body.panVatNo);
    if (pan !== null) {
      if (!PAN_FORMAT.test(pan)) {
        const message = 'must be 5 to 20 letters, digits or hyphens';
        throw new BadRequestException({
          code: 'bad_request',
          message,
          fieldErrors: { panVatNo: message },
        });
      }
      const panProblem = nepalPanProblem(country, pan);
      if (panProblem !== null) {
        throw new BadRequestException({
          code: 'bad_request',
          message: panProblem,
          fieldErrors: { panVatNo: panProblem },
        });
      }
      await this.assertPanFree(tx, scope.tenantId, pan);
    }

    const code = await this.issuePartyCode(tx, scope, now);
    const partyId = randomUUID();
    try {
      const [inserted] = await tx
        .insert(parties)
        .values({
          id: partyId,
          tenantId: scope.tenantId,
          code,
          legalName,
          website: body.website ?? null,
          panVatNo: pan,
          industry: body.industry ?? null,
          kind,
          vatRegistered: body.vatRegistered,
          addressLine,
          addressCity,
          country,
          defaultCurrency,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      if (inserted === undefined) throw new Error('parties insert returned no row');
      for (const role of roleList) {
        await this.roles.attachRoleInTx(tx, scope, actor, partyId, role, now);
      }
      const contact: CreatePartyContactBody = {
        ...body.contact,
        fullName: contactName,
        isPrimary: true,
      };
      await this.contacts.createInTx(tx, scope, partyId, contact, now);
    } catch (error) {
      if (pan !== null && isUnique(error, partyPanIndex)) throw this.duplicatePan(pan);
      throw error;
    }
    const created = await this.loadParty(tx, scope.tenantId, partyId, true);
    if (created === null) throw new Error('created party could not be read back');
    return created;
  }

  /**
   * PATCH /v1/parties/:id: identity fields only. R-3: an admin (admin.roles.write) may edit any organization; a
   * role owner may edit a single-role organization. `expectedVersion` is checked against the derived version.
   */
  async update(
    id: string,
    expectedVersion: number,
    fields: Omit<UpdatePartyBody, 'expectedVersion'>,
  ): Promise<PartyDto> {
    const { scope, actor, principal } = this.caller.current();
    assertPartyStaff(principal);
    if (Object.values(fields).every((value) => value === undefined)) {
      throw new BadRequestException('at least one field to change is required');
    }
    const now = this.clock();
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await loadPartyRow(tx, scope.tenantId, id, true);
      if (row === undefined) throw partyNotFound();
      const roles = (await loadPartyRoles(tx, scope.tenantId, [id])).get(id) ?? [];
      const isAdmin = decide(principal, 'admin.roles.write').allowed;
      if (!isAdmin) {
        if (roles.length === 1) this.authz.assert(roleWritePermission(roles[0]!));
        else this.authz.assert('admin.roles.write');
      }
      if (partyVersion(row) !== expectedVersion) {
        throw new ConflictException(
          'This record was changed by someone else; reload it and try again',
        );
      }
      if ((fields.addressLine !== undefined) !== (fields.addressCity !== undefined)) {
        throw new BadRequestException({
          code: 'bad_request',
          message: 'give both address line and address city, or neither',
        });
      }

      const nextLegalName = fields.legalName ?? row.legalName;
      const nextCountry = fields.country ?? row.country;
      const nextKind: PartyKind = fields.kind ?? row.kind;
      if (fields.country !== undefined || fields.kind !== undefined) {
        const kindProblem = kindCountryProblem(nextKind, nextCountry);
        if (kindProblem !== null) {
          throw new BadRequestException({
            code: 'bad_request',
            message: kindProblem,
            fieldErrors: { kind: kindProblem },
          });
        }
      }

      let nextPan: string | null;
      if (fields.panVatNo === undefined) nextPan = row.panVatNo;
      else if (fields.panVatNo === null) nextPan = null;
      else nextPan = normalizePan(fields.panVatNo);
      if (fields.panVatNo !== undefined || fields.country !== undefined) {
        if (nextPan !== null && !PAN_FORMAT.test(nextPan)) {
          const message = 'must be 5 to 20 letters, digits or hyphens';
          throw new BadRequestException({
            code: 'bad_request',
            message,
            fieldErrors: { panVatNo: message },
          });
        }
        const panProblem = nepalPanProblem(nextCountry, nextPan);
        if (panProblem !== null) {
          throw new BadRequestException({
            code: 'bad_request',
            message: panProblem,
            fieldErrors: { panVatNo: panProblem },
          });
        }
      }
      if (nextPan !== null && nextPan !== row.panVatNo) {
        await this.assertPanFree(tx, scope.tenantId, nextPan, id);
      }

      const nextWebsite = fields.website === undefined ? row.website : fields.website;
      const nextIndustry = fields.industry === undefined ? row.industry : fields.industry;
      const nextVatRegistered = fields.vatRegistered ?? row.vatRegistered;
      const nextAddressLine =
        fields.addressLine === undefined ? row.addressLine : fields.addressLine;
      const nextAddressCity =
        fields.addressCity === undefined ? row.addressCity : fields.addressCity;
      if ((nextAddressLine === null) !== (nextAddressCity === null)) {
        throw new BadRequestException({
          code: 'bad_request',
          message: 'give both address line and address city, or neither',
        });
      }
      const nextCurrency =
        fields.defaultCurrency === undefined ? row.defaultCurrency : fields.defaultCurrency;

      const changes =
        nextLegalName !== row.legalName ||
        nextWebsite !== row.website ||
        nextPan !== row.panVatNo ||
        nextIndustry !== row.industry ||
        nextKind !== row.kind ||
        nextVatRegistered !== row.vatRegistered ||
        nextAddressLine !== row.addressLine ||
        nextAddressCity !== row.addressCity ||
        nextCountry !== row.country ||
        nextCurrency !== row.defaultCurrency;
      if (!changes) {
        const unchanged = await this.loadParty(tx, scope.tenantId, id, true);
        if (unchanged === null) throw partyNotFound();
        return unchanged;
      }

      const nextUpdatedAt = nextPartyUpdatedAt(row.updatedAt, now);
      try {
        await tx
          .update(parties)
          .set({
            legalName: nextLegalName,
            website: nextWebsite,
            panVatNo: nextPan,
            industry: nextIndustry,
            kind: nextKind,
            vatRegistered: nextVatRegistered,
            addressLine: nextAddressLine,
            addressCity: nextAddressCity,
            country: nextCountry,
            defaultCurrency: nextCurrency,
            updatedAt: nextUpdatedAt,
          })
          .where(and(eq(parties.tenantId, scope.tenantId), eq(parties.id, id)));
      } catch (error) {
        if (nextPan !== null && isUnique(error, partyPanIndex)) throw this.duplicatePan(nextPan);
        throw error;
      }
      const updated = await this.loadParty(tx, scope.tenantId, id, true);
      if (updated === null) throw partyNotFound();
      return updated;
    });
  }

  /**
   * R-2: the party holding `code` as its neutral number or as a legacy alias (old customer number / vendor code),
   * optionally narrowed to one role. For GL opening and imports; case-insensitive on the trimmed code.
   */
  async findByCodeOrAlias(
    q: PartyQuery,
    tenantId: string,
    code: string,
    role?: PartyRole,
  ): Promise<PartyDto | null> {
    const trimmed = code.trim();
    if (trimmed === '') return null;
    const aliasMatch = sql`EXISTS (SELECT 1 FROM ${partyAliases} pa WHERE pa.tenant_id = ${parties.tenantId} AND pa.party_id = ${parties.id} AND lower(pa.code) = lower(${trimmed}))`;
    const roleMatch =
      role === undefined
        ? undefined
        : sql`EXISTS (SELECT 1 FROM ${partyRoles} pr WHERE pr.tenant_id = ${parties.tenantId} AND pr.party_id = ${parties.id} AND pr.role = ${role})`;
    const where = and(
      eq(parties.tenantId, tenantId),
      or(sql`lower(${parties.code}) = lower(${trimmed})`, aliasMatch),
      roleMatch,
    );
    const [row] = await q
      .select()
      .from(parties)
      .where(where)
      .orderBy(asc(parties.createdAt), asc(parties.id))
      .limit(1);
    if (row === undefined) return null;
    return this.loadParty(q, tenantId, row.id, false);
  }

  /** Q-7: the party whose normalized legal name is exactly `legalName`, or null. */
  async findExactNormalizedName(
    q: PartyQuery,
    tenantId: string,
    legalName: string,
  ): Promise<PartyNearMatch | null> {
    const target = normalizePartyName(legalName);
    if (target === '') return null;
    const rows = await q
      .select({
        id: parties.id,
        code: parties.code,
        legalName: parties.legalName,
        panVatNo: parties.panVatNo,
      })
      .from(parties)
      .where(eq(parties.tenantId, tenantId))
      .orderBy(asc(parties.createdAt), asc(parties.id));
    const match = rows.find((row) => normalizePartyName(row.legalName) === target);
    if (match === undefined) return null;
    const roles = (await loadPartyRoles(q, tenantId, [match.id])).get(match.id) ?? [];
    return {
      partyId: match.id,
      code: match.code,
      legalName: match.legalName,
      panVatNo: match.panVatNo,
      roles,
      reason: 'similar_name',
    };
  }

  /**
   * Q-7 near matches: existing parties sharing the PAN, an email domain, or a similar normalized name. Exact
   * normalized-name matches are included as `similar_name` (call findExactNormalizedName to treat them as the same
   * organization). One entry per party, best reason first.
   */
  async findNearMatches(
    q: PartyQuery,
    tenantId: string,
    input: {
      legalName?: string | null;
      panVatNo?: string | null;
      emails?: readonly string[];
      excludePartyId?: string;
      limit?: number;
    },
  ): Promise<PartyNearMatch[]> {
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 50);
    const priorities: Record<PartyNearMatch['reason'], number> = {
      same_pan: 0,
      same_email_domain: 1,
      similar_name: 2,
    };
    const found = new Map<string, PartyNearMatch['reason']>();
    const consider = (partyId: string, reason: PartyNearMatch['reason']): void => {
      if (partyId === input.excludePartyId) return;
      const existing = found.get(partyId);
      if (existing === undefined || priorities[reason] < priorities[existing]) {
        found.set(partyId, reason);
      }
    };

    const panRaw = input.panVatNo?.trim() ?? '';
    if (panRaw !== '') {
      const pan = normalizePan(panRaw);
      const rows = await q
        .select({ id: parties.id })
        .from(parties)
        .where(
          and(
            eq(parties.tenantId, tenantId),
            eq(parties.panVatNo, pan),
            input.excludePartyId === undefined ? undefined : ne(parties.id, input.excludePartyId),
          ),
        )
        .limit(limit);
      for (const row of rows) consider(row.id, 'same_pan');
    }

    const domains = [
      ...new Set(
        (input.emails ?? [])
          .map(emailDomainOf)
          .filter((domain): domain is string => domain !== null),
      ),
    ];
    if (domains.length > 0) {
      const domainList = sql.join(
        domains.map((domain) => sql`${domain}`),
        sql`, `,
      );
      const primaryDomain = sql`lower(split_part(${partyContacts.emailNorm}, '@', 2)) IN (${domainList})`;
      const childDomain = sql`EXISTS (SELECT 1 FROM ${partyContactEmails} pce WHERE pce.tenant_id = ${partyContacts.tenantId} AND pce.contact_id = ${partyContacts.id} AND lower(split_part(pce.email_norm, '@', 2)) IN (${domainList}))`;
      const rows = await q
        .selectDistinct({ partyId: partyContacts.partyId })
        .from(partyContacts)
        .where(
          and(
            eq(partyContacts.tenantId, tenantId),
            isNull(partyContacts.removedAt),
            or(primaryDomain, childDomain),
            input.excludePartyId === undefined
              ? undefined
              : ne(partyContacts.partyId, input.excludePartyId),
          ),
        )
        .limit(limit);
      for (const row of rows) consider(row.partyId, 'same_email_domain');
    }

    const inputName = input.legalName?.trim() ?? '';
    if (inputName !== '') {
      const normalized = normalizePartyName(inputName);
      if (normalized !== '') {
        const exact = sql`${normalizedLegalNameExpr} = ${normalized}`;
        const similar = sql`word_similarity(${normalized}, ${normalizedLegalNameExpr}) >= 0.45`;
        const rows = await q
          .select({ id: parties.id })
          .from(parties)
          .where(
            and(
              eq(parties.tenantId, tenantId),
              or(exact, similar),
              input.excludePartyId === undefined ? undefined : ne(parties.id, input.excludePartyId),
            ),
          )
          .orderBy(
            sql`(${normalizedLegalNameExpr} = ${normalized}) DESC`,
            sql`word_similarity(${normalized}, ${normalizedLegalNameExpr}) DESC`,
            asc(parties.legalName),
            asc(parties.id),
          )
          .limit(limit);
        for (const row of rows) consider(row.id, 'similar_name');
      }
    }

    const ids = [...found.keys()];
    if (ids.length === 0) return [];
    const partyRows = await q
      .select({
        id: parties.id,
        code: parties.code,
        legalName: parties.legalName,
        panVatNo: parties.panVatNo,
      })
      .from(parties)
      .where(and(eq(parties.tenantId, tenantId), inArray(parties.id, ids)));
    const byId = new Map(partyRows.map((row) => [row.id, row]));
    const roleMap = await loadPartyRoles(q, tenantId, ids);
    const matches: PartyNearMatch[] = [];
    for (const id of ids) {
      const row = byId.get(id);
      const reason = found.get(id);
      if (row === undefined || reason === undefined) continue;
      matches.push({
        partyId: row.id,
        code: row.code,
        legalName: row.legalName,
        panVatNo: row.panVatNo,
        roles: roleMap.get(id) ?? [],
        reason,
      });
    }
    matches.sort(
      (a, b) =>
        priorities[a.reason] - priorities[b.reason] ||
        a.legalName.localeCompare(b.legalName) ||
        a.code.localeCompare(b.code),
    );
    return matches.slice(0, limit);
  }

  private duplicatePan(pan: string, existing?: { id: string; code: string }): ConflictException {
    return new ConflictException({
      code: 'duplicate_pan_vat',
      message:
        existing === undefined
          ? `A party with PAN/VAT number ${pan} already exists`
          : `A party with PAN/VAT number ${pan} already exists (${existing.code})`,
      ...(existing === undefined ? {} : { details: { partyId: existing.id, code: existing.code } }),
    });
  }

  private async assertPanFree(
    q: PartyQuery,
    tenantId: string,
    pan: string,
    exceptId?: string,
  ): Promise<void> {
    const [existing] = await q
      .select({ id: parties.id, code: parties.code })
      .from(parties)
      .where(
        and(
          eq(parties.tenantId, tenantId),
          eq(parties.panVatNo, pan),
          exceptId === undefined ? undefined : ne(parties.id, exceptId),
        ),
      )
      .limit(1);
    if (existing !== undefined) throw this.duplicatePan(pan, existing);
  }

  /**
   * The next neutral PTY number, from the tenant's default entity series (NumberingService). When the tenant has
   * no default entity, falls back to the next free PTY-LEGACY-xxxxxx code.
   */
  private async issuePartyCode(q: DbTransaction, scope: TxScope, now: Date): Promise<string> {
    const [entity] = await q
      .select({ id: organizations.id })
      .from(organizations)
      .where(and(eq(organizations.tenantId, scope.tenantId), eq(organizations.isDefault, true)))
      .limit(1);
    if (entity === undefined) return this.issueFallbackPartyCode(q, scope.tenantId);
    await q.execute(sql`SELECT set_config('bos.organization_id', ${entity.id}, true)`);
    try {
      return await this.numbering.next(q, PARTY_SERIES, now);
    } finally {
      await q.execute(sql`SELECT set_config('bos.organization_id', ${scope.organizationId}, true)`);
    }
  }

  private async issueFallbackPartyCode(q: DbTransaction, tenantId: string): Promise<string> {
    const [countRow] = await q
      .select({ n: sql<number>`count(*)::int` })
      .from(parties)
      .where(eq(parties.tenantId, tenantId));
    let next = (countRow?.n ?? 0) + 1;
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const code = `PTY-LEGACY-${String(next).padStart(6, '0')}`;
      const [taken] = await q
        .select({ id: parties.id })
        .from(parties)
        .where(and(eq(parties.tenantId, tenantId), eq(parties.code, code)))
        .limit(1);
      if (taken === undefined) return code;
      next += 1;
    }
    throw new Error('could not allocate a fallback party code');
  }
}
