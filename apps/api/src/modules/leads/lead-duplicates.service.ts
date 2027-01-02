// LeadDuplicatesService: the duplicate hint of the new-lead form (F1-Q54 a). Read-only, and never a block: it only
// names leads and customers that look like the party being typed, so the salesperson can open them first.
// - "authorization is deny-by-default": a lead match goes through the leads list's own predicate (scoped() plus
//   scopeWhereFor(principal, leads, 'crm.lead.read'), the SQL twin of can()), and a customer candidate through
//   customerVisibleWhere(principal, customers) (the customers list's SQL twin of can()) in the same WHERE as its
//   LIMIT, so an unreadable customer never takes a candidate slot; the pure can(principal, 'customer.read',
//   customerRef(...)) that GET /v1/customers/:id decides with then re-checks each row. A record the caller may not
//   read is dropped before anything about it (id, name, count, rank) leaves this service.
// - Tenant-scoped always: every query filters the caller's tenant (and, for leads, the acting entity).
// Matching: email lower-cased and trimmed, equal; phone by its last 7 to 10 digits against ANY of the person's numbers
// (FX9: a lead's rows in lead_phones, a customer contact's in customer_contact_phones; E.164 stores digits after '+');
// company and person by pg_trgm word similarity (the `<%` operator the 0059/0060 trigram indexes serve, at
// searchPage's threshold) or a case-insensitive prefix. Ranking: an exact email or phone first, then an exact
// (case-insensitive) company or person, then the higher word similarity.
import {
  LEAD_DUPLICATE_LIMIT,
  LEAD_DUPLICATE_MIN_LENGTH,
  LEAD_DUPLICATE_MIN_PHONE_DIGITS,
  type LeadDuplicateField,
  type LeadDuplicateMatch,
  type LeadDuplicatesQuery,
} from '@bos/contracts';
import {
  customers,
  leadPhones,
  leads,
  parties,
  partyAliases,
  partyContactPhones,
  partyContacts,
  scoped,
} from '@bos/db';
import { HttpException, Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, isNull, notInArray, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import { scopeWhereFor } from '../../platform/authz/authz.service';
import { can } from '../../platform/authz/can';
import { DB, type Db, inTransaction, type DbTransaction } from '../../platform/db/db.module';
import { resolveTenantScope } from '../../platform/db/tenant-scope';
import { escapeLike, FUZZY_WORD_SIMILARITY } from '../../platform/list';
import { customerVisibleWhere } from '../customers/customer-read-scope';
import { customerRef } from '../customers/customers.service';
import { LeadsCaller } from './leads.caller';

/** Readable customer rows read before the per-record can() re-check; the hint shows at most LEAD_DUPLICATE_LIMIT. */
const CUSTOMER_CANDIDATES = 25;

/** The typed fields, normalised; a field too short to be useful is undefined and never looked up. */
export interface DuplicateProbe {
  company?: string | undefined;
  name?: string | undefined;
  email?: string | undefined;
  /** The last 7 to 10 digits of the typed phone. */
  phoneTail?: string | undefined;
}

/** Normalises the query; null when no field is long enough to look up. */
export function duplicateProbe(q: LeadDuplicatesQuery): DuplicateProbe | null {
  const text = (v: string | undefined) => {
    const t = v?.trim().replace(/\s+/g, ' ');
    return t !== undefined && t.length >= LEAD_DUPLICATE_MIN_LENGTH ? t : undefined;
  };
  const email = text(q.email)?.toLowerCase();
  const digits = (q.phone ?? '').replace(/\D/g, '');
  const probe: DuplicateProbe = {
    company: text(q.company),
    name: text(q.name),
    email,
    phoneTail: digits.length >= LEAD_DUPLICATE_MIN_PHONE_DIGITS ? digits.slice(-10) : undefined,
  };
  return Object.values(probe).some((v) => v !== undefined) ? probe : null;
}

/** `q <% column` (served by the trigram GIN index) or a case-insensitive prefix. */
const similar = (q: string, column: AnyPgColumn): SQL =>
  sql`(${q}::text <% ${column} OR ${column} ILIKE ${`${escapeLike(q)}%`})`;

/** The stored E.164 number ends in the typed digits (only digits follow its '+'). */
const phoneEndsWith = (tail: string, column: AnyPgColumn): SQL =>
  sql`right(${column}, ${tail.length}) = ${tail}`;

/** One of the lead's own numbers (any row, not only the primary) ends in the typed digits. */
const leadPhoneEndsWith = (tail: string): SQL =>
  sql`EXISTS (SELECT 1 FROM ${leadPhones} WHERE ${leadPhones.tenantId} = ${leads.tenantId} AND ${
    leadPhones.organizationId
  } = ${leads.organizationId} AND ${leadPhones.leadId} = ${leads.id} AND ${phoneEndsWith(
    tail,
    leadPhones.e164,
  )})`;

/** One of the contact's numbers (any row, not only the primary) ends in the typed digits. */
const contactPhoneEndsWith = (tail: string): SQL =>
  sql`EXISTS (SELECT 1 FROM ${partyContactPhones} WHERE ${partyContactPhones.tenantId} = ${
    partyContacts.tenantId
  } AND ${partyContactPhones.contactId} = ${partyContacts.id} AND ${phoneEndsWith(
    tail,
    partyContactPhones.e164,
  )})`;

/** The column equals the typed text, ignoring case. */
const sameText = (q: string, column: AnyPgColumn): SQL => sql`lower(${column}) = lower(${q}::text)`;

/** How well the typed text matches a word run of the column, 0..1 (0 for a NULL column). */
const closeness = (q: string, column: AnyPgColumn): SQL =>
  sql`coalesce(word_similarity(${q}::text, ${column}), 0)`;

/** A numeric sort key of the select: the SQL, or a constant 0 when the field was not typed. */
const score = (value: string | undefined, build: (v: string) => SQL): SQL<number> =>
  value === undefined ? sql<number>`0` : sql<number>`${build(value)}`;

/** A boolean column of the select: the SQL, or a constant false when the field was not typed. */
const flag = (value: string | undefined, build: (v: string) => SQL): SQL<boolean> =>
  value === undefined ? sql<boolean>`false` : sql<boolean>`coalesce(${build(value)}, false)`;

const fieldsOf = (row: Record<LeadDuplicateField, boolean>): LeadDuplicateField[] =>
  (['company', 'name', 'email', 'phone'] as const).filter((f) => row[f]);

@Injectable()
export class LeadDuplicatesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: LeadsCaller,
  ) {}

  /**
   * A database error is rethrown as a generic Error with no message detail and no `cause`: Drizzle's query error
   * carries the bound params (the typed email, phone, name and company) in its message, and an unhandled error is
   * logged with its message, stack and cause. An HttpException (the caller lookup) passes through unchanged.
   */
  async find(q: LeadDuplicatesQuery): Promise<LeadDuplicateMatch[]> {
    const probe = duplicateProbe(q);
    if (probe === null) return [];
    try {
      return await this.lookup(probe);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new Error('The lead duplicate lookup failed');
    }
  }

  private lookup(probe: DuplicateProbe): Promise<LeadDuplicateMatch[]> {
    const decision = resolveTenantScope();
    return inTransaction(this.db, async (tx) => {
      // searchPage's typo tolerance, transaction-local. The transaction comes from connect(), which the tenant pool does not wrap: set the tenant here too (one round trip).
      if (decision.kind === 'tenant') {
        await tx.execute(
          sql`SELECT set_config('pg_trgm.word_similarity_threshold', ${FUZZY_WORD_SIMILARITY}, true), set_config('bos.tenant_id', ${decision.tenantId}, true)`,
        );
      } else {
        await tx.execute(
          sql`SELECT set_config('pg_trgm.word_similarity_threshold', ${FUZZY_WORD_SIMILARITY}, true)`,
        );
      }
      const found = [...(await this.customers(tx, probe)), ...(await this.leads(tx, probe))];
      // More fields matched first; customers before leads on a tie (the record a lead would convert into).
      return found
        .map((m, i) => ({ m, i }))
        .sort((a, b) => b.m.matchedOn.length - a.m.matchedOn.length || a.i - b.i)
        .map(({ m }) => m);
    });
  }

  /** Leads under the leads list's read scope (see the file header). */
  private async leads(tx: DbTransaction, p: DuplicateProbe): Promise<LeadDuplicateMatch[]> {
    const { scope, principal } = this.caller.current();
    const company = flag(p.company, (v) => similar(v, leads.companyName));
    const name = flag(p.name, (v) => similar(v, leads.contactName));
    const email = flag(p.email, (v) => sql`${leads.emailNorm} = ${v}`);
    const phone = flag(p.phoneTail, leadPhoneEndsWith);
    const exact = sql<boolean>`(${flag(p.company, (v) => sameText(v, leads.companyName))} OR ${flag(
      p.name,
      (v) => sameText(v, leads.contactName),
    )})`;
    const companyScore = score(p.company, (v) => closeness(v, leads.companyName));
    const nameScore = score(p.name, (v) => closeness(v, leads.contactName));
    const rows = await tx
      .select({
        id: leads.id,
        number: leads.number,
        title: leads.title,
        stage: leads.stage,
        companyName: leads.companyName,
        company,
        name,
        email,
        phone,
      })
      .from(leads)
      .where(
        scoped(scope).where(
          leads,
          and(
            scopeWhereFor(principal, leads, 'crm.lead.read'),
            // Open leads only: a converted lead is its customer now, a lost one is over (R6O, "Already a lead").
            notInArray(leads.stage, ['converted', 'lost']),
            or(company, name, email, phone),
          ),
        ),
      )
      // Strongest first (an exact email or phone over a similar name), so the cap never drops a sure match; then an
      // exact company or person, more similar fields, and the closer similarity.
      .orderBy(
        desc(sql`${email}::int + ${phone}::int`),
        desc(sql`${exact}::int`),
        desc(sql`${company}::int + ${name}::int`),
        desc(sql`greatest(${companyScore}, ${nameScore})`),
        desc(leads.createdAt),
        desc(leads.id),
      )
      .limit(LEAD_DUPLICATE_LIMIT);
    return rows.map((r) => ({
      kind: 'lead' as const,
      id: r.id,
      label: `${r.companyName} (${r.number})`,
      title: r.title,
      stage: r.stage,
      matchedOn: fieldsOf(r),
    }));
  }

  /**
   * Customers of the tenant (they belong to no entity) that the caller may read and that match by name or through a
   * contact. The read scope sits in the WHERE before the LIMIT, so hidden customers neither take candidate slots nor
   * shift the order; can() re-checks each row before it is labelled or counted.
   */
  private async customers(tx: DbTransaction, p: DuplicateProbe): Promise<LeadDuplicateMatch[]> {
    const { scope, principal } = this.caller.current();
    if (principal.orgKind !== 'staff') return [];
    // The company text also finds a customer by its PAN/VAT or its number (a prefix), so a salesperson can type either.
    const company = flag(
      p.company,
      (v) =>
        sql`(${similar(v, parties.legalName)} OR ${parties.panVatNo} ILIKE ${`${escapeLike(v)}%`} OR ${
          parties.code
        } ILIKE ${`${escapeLike(v)}%`} OR EXISTS (SELECT 1 FROM ${partyAliases} pa WHERE pa.tenant_id = ${parties.tenantId} AND pa.party_id = ${parties.id} AND pa.code ILIKE ${`${escapeLike(v)}%`}))`,
    );
    const name = flag(p.name, (v) => similar(v, partyContacts.fullName));
    const email = flag(p.email, (v) => sql`${partyContacts.emailNorm} = ${v}`);
    const phone = flag(p.phoneTail, contactPhoneEndsWith);
    // Grouped by customer: the legal name is per row, the contact terms aggregate over its contacts.
    const exact = sql<boolean>`(${flag(p.company, (v) => sameText(v, parties.legalName))} OR bool_or(${flag(
      p.name,
      (v) => sameText(v, partyContacts.fullName),
    )}))`;
    const companyScore = score(p.company, (v) => closeness(v, parties.legalName));
    const nameScore = score(p.name, (v) => sql`max(${closeness(v, partyContacts.fullName)})`);
    const rows = await tx
      .select({
        id: customers.id,
        tenantId: customers.tenantId,
        ownerUserId: customers.ownerUserId,
        legalName: parties.legalName,
        country: parties.country,
        number: parties.code,
        pan: parties.panVatNo,
        company: sql<boolean>`bool_or(${company})`,
        name: sql<boolean>`bool_or(${name})`,
        email: sql<boolean>`bool_or(${email})`,
        phone: sql<boolean>`bool_or(${phone})`,
      })
      .from(customers)
      .innerJoin(
        parties,
        and(eq(parties.tenantId, customers.tenantId), eq(parties.id, customers.id)),
      )
      .leftJoin(
        partyContacts,
        and(
          eq(partyContacts.tenantId, customers.tenantId),
          eq(partyContacts.partyId, customers.id),
        ),
      )
      .where(
        and(
          eq(customers.tenantId, scope.tenantId),
          isNull(customers.mergedIntoId),
          customerVisibleWhere(principal, customers),
          or(company, name, email, phone),
        ),
      )
      .groupBy(customers.id, parties.id)
      // Exact contact matches first, then an exact name, then name similarity; can() below re-checks these rows.
      .orderBy(
        desc(sql`bool_or(${email}) OR bool_or(${phone})`),
        desc(exact),
        desc(sql`bool_or(${company})`),
        desc(sql`greatest(${companyScore}, ${nameScore})`),
        parties.legalName,
        customers.id,
      )
      .limit(CUSTOMER_CANDIDATES);
    return rows
      .filter((r) => can(principal, 'customer.read', customerRef(r, principal)).allowed)
      .slice(0, LEAD_DUPLICATE_LIMIT)
      .map((r) => ({
        kind: 'customer' as const,
        id: r.id,
        label: r.legalName,
        country: r.country,
        number: r.number,
        pan: r.pan,
        matchedOn: fieldsOf(r),
      }));
  }
}
