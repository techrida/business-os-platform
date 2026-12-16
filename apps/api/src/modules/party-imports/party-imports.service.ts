// The unified customer/vendor import (round 5 K1; business-card master-schema correction 2026-12-16).
//   preview  parses the upload (.csv, .xlsx or .ods) with the ONE master 18-column schema, checks every line,
//            routes each row by party_type, groups repeated party_type + legal name as additional contacts on the
//            same organisation, marks the lines whose contact already exists or adds nothing, and stores the result
//            as a `previewed` `party` batch (party_import_batches). Nothing else is written.
//   (a preview left uncommitted for 7 days is `expired` and its rows cleared by the worker, see party-import-expiry.sweeper)
//   commit   creates the valid lines of a batch in ONE transaction: a new customer or vendor through
//            CustomersService.createInTx / VendorsService.createInTx, an existing one matched by type + PAN/name, and
//            each contact through createContactInTx. Vendors start as drafts like hand-created ones. The importer is the
//            actor of every audited row.
// Idempotent by construction: an organisation is matched by its PAN when the file gives one, otherwise its normalised
// name; a contact already on that organisation is a duplicate that is skipped, so uploading the same file again
// creates nothing. A committed batch is returned as it is when committed again. Concurrent commits of one tenant and
// kind queue on an advisory lock, so two batches cannot both pass the match check for the same company.
// Tenancy: every lookup is by the caller's tenant; another tenant's PAN neither matches nor is revealed. The file is
// never stored (no bucket, no document row): only what was read from it is kept in the batch record.
import {
  CountryCodeSchema,
  parseEmailsCell,
  parsePhonesCell,
  PartyImportRowSchema,
  PARTY_IMPORT_MAX_BYTES,
  type PartyImportBatch,
  type PartyImportDetail,
  type PartyImportKind,
  type PartyImportRow,
  type PartyType,
  type PhoneLabel,
  type VendorKind,
} from '@bos/contracts';
import {
  customerContactEmails,
  customerContactPhones,
  customerContacts,
  customers,
  partyImportBatches,
  scoped,
  vendorContactEmails,
  vendorContactPhones,
  vendorContacts,
  vendors,
} from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  PayloadTooLargeException,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import { AuditService } from '../../platform/audit/audit.service';
import { AuthzService } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { READ_ONLY, withTx, type TxScope } from '../../platform/db/tx';
import { normalizeName, panMatchKey } from '../customers/customers.normalize';
import { CustomersService } from '../customers/customers.service';
import { VendorsService } from '../vendors/vendors.service';
import { PartyImportsCaller } from './party-imports.caller';
import { readPartyFile, type PartyImportFormat } from './party-import.files';
import { buildRows, countStatuses, identityKey, PartyImportFileError } from './party-import.rules';

/** Injection token for a test clock; production falls back to the system time. */
export const PARTY_IMPORTS_CLOCK = Symbol('PARTY_IMPORTS_CLOCK');

type BatchRow = typeof partyImportBatches.$inferSelect;

const RowsSchema = z.array(PartyImportRowSchema);
const ALREADY_EXISTS = 'Already exists in this company, so it is skipped';

const toBatch = (row: BatchRow): PartyImportBatch => ({
  id: row.id,
  kind: row.kind,
  status: row.status,
  fileName: row.fileName,
  rowCount: row.rowCount,
  validCount: row.validCount,
  createdCount: row.createdCount,
  duplicateCount: row.duplicateCount,
  errorCount: row.errorCount,
  createdByUserId: row.createdBy,
  createdAt: row.createdAt.toISOString(),
  committedAt: row.committedAt?.toISOString() ?? null,
});

/** The result page's rows: the normalised values stay in the record, they are not sent back. */
const toDetail = (row: BatchRow): PartyImportDetail => ({
  ...toBatch(row),
  rows: RowsSchema.parse(row.rows).map(({ values: _values, ...rest }) => rest),
});

/**
 * The phones of a stored line: the canonical cell `checkPartyImportPlace` wrote at preview, read again. A cell that no
 * longer parses is a broken batch, never a contact silently saved without its numbers.
 */
const storedPhones = (cell: string | undefined) => {
  const parsed = parsePhonesCell(cell ?? '');
  if (!parsed.ok) throw new Error(`A stored import line has unreadable phones: ${parsed.message}`);
  return parsed.phones;
};

const storedEmails = (cell: string | undefined) => {
  const parsed = parseEmailsCell(cell ?? '');
  if (!parsed.ok) throw new Error(`A stored import line has unreadable emails: ${parsed.message}`);
  return parsed.emails;
};

/** The stored phone rows with their labels cell applied (one label per phone number). */
const storedPhoneInputs = (values: Record<string, string>) => {
  const phones = storedPhones(values.contact_phones);
  const rawLabels = values.contact_phone_labels ?? '';
  const labels = rawLabels === '' ? [] : rawLabels.split(';');
  return phones.map((phone, index) => {
    const label = labels[index];
    return label === undefined || label === '' ? phone : { ...phone, label: label as PhoneLabel };
  });
};

const batchNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Import not found' });

interface GroupInfo {
  /** Stable id of a group of rows for one organisation within this batch. */
  id: string;
  nameKey: string;
  panKey: string | null;
  firstLine: number;
}

interface ContactState {
  hasPrimary: boolean;
  emails: Set<string>;
  phones: Set<string>;
  names: Set<string>;
}

interface OrgState extends ContactState {
  group: GroupInfo;
  orgId: string | null;
  merged: boolean;
  orgExists: boolean;
}

const emptyContactState = (): ContactState => ({
  hasPrimary: false,
  emails: new Set(),
  phones: new Set(),
  names: new Set(),
});

/** The contact identity of a row: email keys when it has emails, else phone keys, else its normalised name. */
function contactIdentity(values: Record<string, string>): {
  kind: 'email' | 'phone' | 'name';
  keys: string[];
} | null {
  const emails = parseEmailsCell(values.contact_emails ?? '');
  if (emails.ok && emails.emails.length > 0)
    return { kind: 'email', keys: emails.emails.map((email) => email.email) };
  const phones = parsePhonesCell(values.contact_phones ?? '');
  if (phones.ok && phones.phones.length > 0)
    return { kind: 'phone', keys: phones.phones.map((phone) => phone.e164) };
  const name = normalizeName(values.contact_name ?? '');
  return name === '' ? null : { kind: 'name', keys: [name] };
}

/** The set on ContactState that a contact identity kind belongs to. */
const keySetOf = (state: ContactState, kind: 'email' | 'phone' | 'name'): Set<string> =>
  kind === 'email' ? state.emails : kind === 'phone' ? state.phones : state.names;

@Injectable()
export class PartyImportsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly caller: PartyImportsCaller,
    private readonly customersService: CustomersService,
    private readonly vendorsService: VendorsService,
    private readonly audit: AuditService,
    @Optional() @Inject(PARTY_IMPORTS_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  /** Staff only, and the same grant a person needs to create one such record by hand (in the acting entity). */
  private assertMay(kind: PartyImportKind): void {
    const { scope, principal } = this.caller.current();
    this.assertStaff(principal);
    if (kind === 'customer' || kind === 'party')
      this.authz.assert('customer.write', {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
      });
    if (kind === 'vendor' || kind === 'party') this.authz.assert('vendor.write');
  }

  private mayList(kind: PartyImportKind): boolean {
    try {
      this.assertMay(kind);
      return true;
    } catch (error) {
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
  }

  private assertStaff(p: Principal): void {
    if (p.orgKind !== 'staff')
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: 'no_permission',
      });
  }

  // ------------------------------------------------------------------------------------------------ preview

  async preview(
    fileName: string,
    bytes: Uint8Array,
    format: PartyImportFormat = 'csv',
  ): Promise<PartyImportDetail> {
    const { scope, actor, principal } = this.caller.current();
    this.assertStaff(principal);
    // A caller with no import grant is refused before the file is read; a file is then checked against the grant of
    // each party type it holds (customer-only needs customer.write, vendor-only vendor.write, a mixed file both).
    if (!this.mayList('customer') && !this.mayList('vendor')) this.assertMay('party');
    if (bytes.byteLength > PARTY_IMPORT_MAX_BYTES)
      throw new PayloadTooLargeException({
        code: 'payload_too_large',
        message: 'The file is larger than 2 MB',
      });
    let rows: PartyImportRow[];
    let batchKind: PartyImportKind;
    try {
      const read = await readPartyFile(format, bytes);
      const types = new Set(
        read.records
          .map((record) => (record.cells.party_type ?? '').trim().toLowerCase())
          .filter((type) => type === 'customer' || type === 'vendor'),
      );
      if (types.size === 2) batchKind = 'party';
      else if (types.size === 1) batchKind = [...types][0] as PartyType;
      else batchKind = this.mayList('customer') ? 'customer' : 'vendor';
      this.assertMay(batchKind);
      rows = buildRows(read.records);
    } catch (error) {
      if (error instanceof PartyImportFileError)
        throw new BadRequestException({
          code: 'bad_request',
          reason: 'import_file_invalid',
          message: error.message,
        });
      throw error;
    }
    return withTx(this.db, scope, actor, async (tx) => {
      rows = await this.markExisting(tx, scope, rows);
      const [row] = await tx
        .insert(partyImportBatches)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          kind: batchKind,
          status: 'previewed',
          fileName,
          ...countStatuses(rows),
          rows,
          createdBy: actor.id,
          createdAt: this.clock(),
        })
        .returning();
      await this.audit.record(tx, {
        action: 'party_import.previewed',
        entityType: 'party_import_batch',
        entityId: row!.id,
        after: { kind: batchKind, fileName, ...countStatuses(rows) },
      });
      return toDetail(row!);
    });
  }

  // ------------------------------------------------------------------------------------------------- commit

  async commit(batchId: string): Promise<PartyImportDetail> {
    const { scope, actor } = this.caller.current();
    const now = this.clock();
    return withTx(this.db, scope, actor, async (tx) => {
      const [batch] = await tx
        .select()
        .from(partyImportBatches)
        .where(scoped(scope).where(partyImportBatches, eq(partyImportBatches.id, batchId)))
        .for('update');
      if (batch === undefined) throw batchNotFound();
      this.assertMay(batch.kind);
      if (batch.status === 'committed') return toDetail(batch);
      // An expired preview holds no rows any more (migration 0185): there is nothing to create.
      if (batch.status === 'expired')
        throw new ConflictException({
          code: 'conflict',
          message:
            'This preview expired after 7 days without being imported. Upload the file again.',
        });
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`party-import:${scope.tenantId}:${batch.kind}`}, 0))`,
      );
      // Records may have been added since the preview: look again, at the moment of the write.
      let rows = await this.markExisting(tx, scope, RowsSchema.parse(batch.rows));
      rows = await this.createValid(tx, rows, now);
      const counts = countStatuses(rows);
      const [updated] = await tx
        .update(partyImportBatches)
        .set({
          status: 'committed',
          ...counts,
          rows,
          committedBy: actor.id,
          committedAt: now,
        })
        // The same tenant and entity scope as the read above, and still a preview, as well as the id.
        .where(
          scoped(scope).where(
            partyImportBatches,
            and(eq(partyImportBatches.id, batch.id), eq(partyImportBatches.status, 'previewed')),
          ),
        )
        .returning();
      await this.audit.record(tx, {
        action: 'party_import.committed',
        entityType: 'party_import_batch',
        entityId: batch.id,
        after: { kind: batch.kind, fileName: batch.fileName, ...counts },
      });
      return toDetail(updated!);
    });
  }

  private async createValid(
    tx: DbTransaction,
    rows: PartyImportRow[],
    now: Date,
  ): Promise<PartyImportRow[]> {
    const { scope } = this.caller.current();
    const out: PartyImportRow[] = [];
    const nameIndex = rows.some((r) => r.status === 'valid' && r.values?.party_type === 'vendor')
      ? await this.vendorsService.nameIndex(tx, scope.tenantId)
      : undefined;
    const orgByGroup = new Map<string, string>();
    for (const row of rows) {
      if (row.status !== 'valid' || row.values === undefined) {
        out.push(row);
        continue;
      }
      const v = row.values;
      const type = v.party_type;
      if (type !== 'customer' && type !== 'vendor') {
        out.push({
          ...row,
          status: 'error',
          issues: [{ column: 'party_type', message: 'party type must be customer or vendor' }],
        });
        continue;
      }
      const groupKey = `${type}:${v.__group ?? identityKey(v) ?? `line:${row.line}`}`;
      let recordId = v.__org_id ?? orgByGroup.get(groupKey);
      const hasContact = (v.contact_name ?? '') !== '';
      const isPrimary =
        v.__primary === 'yes' || (v.__primary === undefined && recordId === undefined);
      let createdNewOrg = false;
      if (recordId === undefined) {
        createdNewOrg = true;
        if (type === 'customer') {
          const customer = await this.customersService.createInTx(
            tx,
            scope,
            {
              legalName: v.legal_name!,
              ...(v.website ? { website: v.website } : {}),
              ...(v.pan_vat_no ? { panVatNo: v.pan_vat_no } : {}),
              ...(v.industry ? { industry: v.industry } : {}),
              relationship: 'prospect',
              ...(v.default_currency
                ? { defaultCurrency: v.default_currency as 'NPR' | 'INR' | 'USD' }
                : {}),
              country: CountryCodeSchema.parse(v.country || 'NP'),
              ...(v.address_line && v.address_city
                ? { address: { line: v.address_line, city: v.address_city } }
                : {}),
            },
            now,
          );
          recordId = customer.id;
        } else {
          const country = CountryCodeSchema.parse(v.country || 'NP');
          const vendor = await this.vendorsService.createInTx(
            tx,
            {
              legalName: v.legal_name!,
              kind: v.kind as VendorKind,
              ...(v.pan_vat_no ? { pan: v.pan_vat_no } : {}),
              ...(v.website ? { website: v.website } : {}),
              vatRegistered: v.vat_registered === 'yes',
              country,
              ...(v.address_line && v.address_city
                ? { address: { line: v.address_line, city: v.address_city } }
                : {}),
            },
            now,
            hasContact
              ? {
                  name: v.contact_name!,
                  emails: storedEmails(v.contact_emails),
                  country: v.contact_country ? CountryCodeSchema.parse(v.contact_country) : country,
                  phones: storedPhoneInputs(v),
                  isPrimary,
                }
              : undefined,
            nameIndex,
            v.default_currency
              ? { defaultCurrency: v.default_currency as 'NPR' | 'INR' | 'USD' }
              : undefined,
          );
          recordId = vendor.id;
        }
        orgByGroup.set(groupKey, recordId);
      }
      // A new vendor's first contact went in with createInTx above; every customer contact (new or existing
      // organisation) and every additional vendor contact is saved here.
      if (hasContact && !(type === 'vendor' && createdNewOrg)) {
        const country = CountryCodeSchema.parse(v.contact_country || v.country || 'NP');
        if (type === 'customer') {
          await this.customersService.createContactInTx(
            tx,
            scope,
            recordId,
            {
              fullName: v.contact_name!,
              emails: storedEmails(v.contact_emails),
              country,
              phones: storedPhoneInputs(v),
              isPrimary,
              receivesBilling: false,
              ...(v.contact_title ? { title: v.contact_title } : {}),
            },
            now,
          );
        } else {
          await this.vendorsService.createContactInTx(
            tx,
            scope,
            recordId,
            {
              name: v.contact_name!,
              emails: storedEmails(v.contact_emails),
              country,
              phones: storedPhoneInputs(v),
              isPortalAdmin: false,
              ...(v.contact_title ? { role: v.contact_title } : {}),
            },
            now,
            isPrimary,
          );
        }
      }
      out.push({ ...row, status: 'created', recordId });
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------- reads

  async get(batchId: string): Promise<PartyImportDetail> {
    const { scope, actor } = this.caller.current();
    const row = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [found] = await tx
          .select()
          .from(partyImportBatches)
          .where(scoped(scope).where(partyImportBatches, eq(partyImportBatches.id, batchId)));
        return found;
      },
      READ_ONLY,
    );
    if (row === undefined) throw batchNotFound();
    this.assertMay(row.kind);
    return toDetail(row);
  }

  /** The newest imports of the acting entity, for the kinds the caller may import. */
  async list(kind?: PartyImportKind): Promise<PartyImportBatch[]> {
    const { scope, actor, principal } = this.caller.current();
    this.assertStaff(principal);
    const kinds = (kind === undefined ? (['customer', 'vendor', 'party'] as const) : [kind]).filter(
      (k) => this.mayList(k),
    );
    if (kinds.length === 0) return [];
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select()
          .from(partyImportBatches)
          .where(scoped(scope).where(partyImportBatches, inArray(partyImportBatches.kind, kinds)))
          .orderBy(desc(partyImportBatches.createdAt), desc(partyImportBatches.id))
          .limit(50);
        return rows.map(toBatch);
      },
      READ_ONLY,
    );
  }

  // ---------------------------------------------------------------------------------------- existing records

  /** Existing customer organisations matched by PAN (any, merged included) or name (live ones). */
  private async existingCustomers(
    tx: DbTransaction,
    tenantId: string,
    panKeys: readonly string[],
    nameKeys: readonly string[],
  ): Promise<{
    byPan: Map<string, { id: string; merged: boolean }>;
    byName: Map<string, string>;
  }> {
    const byPan = new Map<string, { id: string; merged: boolean }>();
    const byName = new Map<string, string>();
    if (panKeys.length > 0) {
      const panKey = sql<string>`regexp_replace(${customers.panVatNo}, '[[:space:]-]', '', 'g')`;
      const found = await tx
        .select({ id: customers.id, key: panKey, mergedIntoId: customers.mergedIntoId })
        .from(customers)
        .where(and(eq(customers.tenantId, tenantId), inArray(panKey, [...panKeys])))
        .orderBy(asc(customers.id));
      for (const row of found)
        if (!byPan.has(row.key))
          byPan.set(row.key, { id: row.id, merged: row.mergedIntoId !== null });
    }
    if (nameKeys.length > 0) {
      const found = await tx
        .select({ id: customers.id, nameNorm: customers.nameNorm })
        .from(customers)
        .where(
          and(
            eq(customers.tenantId, tenantId),
            isNull(customers.mergedIntoId),
            inArray(customers.nameNorm, [...nameKeys]),
          ),
        )
        .orderBy(asc(customers.id));
      for (const row of found) if (!byName.has(row.nameNorm)) byName.set(row.nameNorm, row.id);
    }
    return { byPan, byName };
  }

  /** Existing vendor organisations matched by PAN or by the vendors name index. */
  private async existingVendors(
    tx: DbTransaction,
    tenantId: string,
    panKeys: readonly string[],
    nameKeys: readonly string[],
  ): Promise<{ byPan: Map<string, string>; byName: Map<string, string> }> {
    const byPan = new Map<string, string>();
    const byName = new Map<string, string>();
    if (panKeys.length > 0) {
      const panKey = sql<string>`regexp_replace(${vendors.pan}, '[[:space:]-]', '', 'g')`;
      const found = await tx
        .select({ id: vendors.id, pan: vendors.pan, key: panKey })
        .from(vendors)
        .where(and(eq(vendors.tenantId, tenantId), inArray(panKey, [...panKeys])))
        .orderBy(asc(vendors.id));
      for (const row of found)
        if (row.pan !== null && !byPan.has(row.key)) byPan.set(row.key, row.id);
    }
    if (nameKeys.length > 0) {
      const index = await this.vendorsService.nameIndex(tx, tenantId);
      for (const key of nameKeys) {
        const id = index.get(key)?.[0];
        if (id !== undefined) byName.set(key, id);
      }
    }
    return { byPan, byName };
  }

  /** The contact keys and primary flag already stored for each customer organisation in `orgIds`. */
  private async customerContactStates(
    tx: DbTransaction,
    tenantId: string,
    orgIds: readonly string[],
  ): Promise<Map<string, ContactState>> {
    const states = new Map<string, ContactState>(orgIds.map((id) => [id, emptyContactState()]));
    if (orgIds.length === 0) return states;
    const contacts = await tx
      .select({
        id: customerContacts.id,
        customerId: customerContacts.customerId,
        fullName: customerContacts.fullName,
        emailNorm: customerContacts.emailNorm,
        isPrimary: customerContacts.isPrimary,
      })
      .from(customerContacts)
      .where(
        and(
          eq(customerContacts.tenantId, tenantId),
          inArray(customerContacts.customerId, [...orgIds]),
          isNull(customerContacts.removedAt),
        ),
      );
    const ids = contacts.map((contact) => contact.id);
    const emailRows =
      ids.length === 0
        ? []
        : await tx
            .select({
              contactId: customerContactEmails.contactId,
              email: customerContactEmails.emailNorm,
            })
            .from(customerContactEmails)
            .where(
              and(
                eq(customerContactEmails.tenantId, tenantId),
                inArray(customerContactEmails.contactId, ids),
              ),
            );
    const phoneRows =
      ids.length === 0
        ? []
        : await tx
            .select({
              contactId: customerContactPhones.contactId,
              e164: customerContactPhones.e164,
            })
            .from(customerContactPhones)
            .where(
              and(
                eq(customerContactPhones.tenantId, tenantId),
                inArray(customerContactPhones.contactId, ids),
              ),
            );
    const emailByContact = new Map<string, string[]>();
    for (const row of emailRows) {
      const list = emailByContact.get(row.contactId) ?? [];
      list.push(row.email);
      emailByContact.set(row.contactId, list);
    }
    const phoneByContact = new Map<string, string[]>();
    for (const row of phoneRows) {
      const list = phoneByContact.get(row.contactId) ?? [];
      list.push(row.e164);
      phoneByContact.set(row.contactId, list);
    }
    for (const contact of contacts) {
      const state = states.get(contact.customerId);
      if (state === undefined) continue;
      if (contact.isPrimary) state.hasPrimary = true;
      const name = normalizeName(contact.fullName);
      if (name !== '') state.names.add(name);
      if (contact.emailNorm !== null) state.emails.add(contact.emailNorm);
      for (const email of emailByContact.get(contact.id) ?? []) state.emails.add(email);
      for (const phone of phoneByContact.get(contact.id) ?? []) state.phones.add(phone);
    }
    return states;
  }

  /** The contact keys and primary flag already stored for each vendor organisation in `orgIds`. */
  private async vendorContactStates(
    tx: DbTransaction,
    tenantId: string,
    orgIds: readonly string[],
  ): Promise<Map<string, ContactState>> {
    const states = new Map<string, ContactState>(orgIds.map((id) => [id, emptyContactState()]));
    if (orgIds.length === 0) return states;
    const contacts = await tx
      .select({
        id: vendorContacts.id,
        vendorId: vendorContacts.vendorId,
        fullName: vendorContacts.fullName,
        emailNorm: vendorContacts.emailNorm,
        isPrimary: vendorContacts.isPrimary,
      })
      .from(vendorContacts)
      .where(
        and(eq(vendorContacts.tenantId, tenantId), inArray(vendorContacts.vendorId, [...orgIds])),
      );
    const ids = contacts.map((contact) => contact.id);
    const emailRows =
      ids.length === 0
        ? []
        : await tx
            .select({
              contactId: vendorContactEmails.contactId,
              email: vendorContactEmails.emailNorm,
            })
            .from(vendorContactEmails)
            .where(
              and(
                eq(vendorContactEmails.tenantId, tenantId),
                inArray(vendorContactEmails.contactId, ids),
              ),
            );
    const phoneRows =
      ids.length === 0
        ? []
        : await tx
            .select({
              contactId: vendorContactPhones.contactId,
              e164: vendorContactPhones.e164,
            })
            .from(vendorContactPhones)
            .where(
              and(
                eq(vendorContactPhones.tenantId, tenantId),
                inArray(vendorContactPhones.contactId, ids),
              ),
            );
    const emailByContact = new Map<string, string[]>();
    for (const row of emailRows) {
      const list = emailByContact.get(row.contactId) ?? [];
      list.push(row.email);
      emailByContact.set(row.contactId, list);
    }
    const phoneByContact = new Map<string, string[]>();
    for (const row of phoneRows) {
      const list = phoneByContact.get(row.contactId) ?? [];
      list.push(row.e164);
      phoneByContact.set(row.contactId, list);
    }
    for (const contact of contacts) {
      const state = states.get(contact.vendorId);
      if (state === undefined) continue;
      if (contact.isPrimary) state.hasPrimary = true;
      const name = normalizeName(contact.fullName);
      if (name !== '') state.names.add(name);
      if (contact.emailNorm !== null) state.emails.add(contact.emailNorm);
      for (const email of emailByContact.get(contact.id) ?? []) state.emails.add(email);
      for (const phone of phoneByContact.get(contact.id) ?? []) state.phones.add(phone);
    }
    return states;
  }

  /**
   * Marks the lines whose organisation already exists by contact, per party_type. A row is a duplicate only when
   * the same contact is already on that organisation (same email, else phone, else name); repeated rows for one
   * organisation become additional contacts. Valid rows get their group id, matched organisation and effective
   * primary flag in `values` for commit; internal keys are never returned to the screen.
   */
  private async markExisting(
    tx: DbTransaction,
    scope: TxScope,
    rows: PartyImportRow[],
  ): Promise<PartyImportRow[]> {
    const cleaned = rows.map((row): PartyImportRow => {
      if (row.values === undefined) return row;
      const values = { ...row.values };
      delete values.__group;
      delete values.__org_id;
      delete values.__primary;
      return { ...row, values };
    });
    const annotated = new Map<number, PartyImportRow>();
    for (const type of ['customer', 'vendor'] as const) {
      const subset = cleaned.filter(
        (row): row is PartyImportRow & { values: Record<string, string> } =>
          row.status === 'valid' && row.values !== undefined && row.values.party_type === type,
      );
      if (subset.length === 0) continue;
      for (const row of await this.markExistingForType(tx, scope, type, subset)) {
        annotated.set(row.line, row);
      }
    }
    return cleaned.map((row) =>
      row.status === 'valid' &&
      row.values !== undefined &&
      (row.values.party_type === 'customer' || row.values.party_type === 'vendor')
        ? (annotated.get(row.line) ?? row)
        : row,
    );
  }

  private async markExistingForType(
    tx: DbTransaction,
    scope: TxScope,
    type: PartyType,
    rows: readonly (PartyImportRow & { values: Record<string, string> })[],
  ): Promise<PartyImportRow[]> {
    // Pre-pass: group valid rows of this type by organisation (same normalised legal name, or same PAN).
    const groupsByName = new Map<string, GroupInfo[]>();
    const groupsByPan = new Map<string, GroupInfo>();
    const groups: GroupInfo[] = [];
    const rowGroup = new Map<number, GroupInfo>();
    for (const row of rows) {
      const values = row.values;
      const nameKey = normalizeName(values.legal_name ?? '');
      const panKey = panMatchKey(values.pan_vat_no ?? '');
      let group = panKey === null ? undefined : groupsByPan.get(panKey);
      if (group === undefined) {
        const candidates = groupsByName.get(nameKey) ?? [];
        group = candidates.find(
          (candidate) =>
            panKey === null || candidate.panKey === null || candidate.panKey === panKey,
        );
      }
      if (group === undefined) {
        group = { id: `line:${row.line}`, nameKey, panKey, firstLine: row.line };
        const list = groupsByName.get(nameKey) ?? [];
        list.push(group);
        groupsByName.set(nameKey, list);
        groups.push(group);
      }
      if (panKey !== null) {
        if (group.panKey === null) group.panKey = panKey;
        if (group.panKey === panKey) groupsByPan.set(panKey, group);
      }
      rowGroup.set(row.line, group);
    }
    if (groups.length === 0) return [...rows];

    const panKeys = [
      ...new Set(
        groups
          .map((group) => group.panKey)
          .filter((key): key is string => key !== null && key !== ''),
      ),
    ];
    const nameKeysWithoutPan = [
      ...new Set(groups.filter((group) => group.panKey === null).map((group) => group.nameKey)),
    ];
    const matched = new Map<string, { id: string; merged: boolean }>();
    const matchedIds = new Set<string>();
    if (type === 'customer') {
      const existing = await this.existingCustomers(
        tx,
        scope.tenantId,
        panKeys,
        nameKeysWithoutPan,
      );
      for (const group of groups) {
        const found =
          group.panKey !== null
            ? existing.byPan.get(group.panKey)
            : (() => {
                const id = existing.byName.get(group.nameKey);
                return id === undefined ? undefined : { id, merged: false };
              })();
        if (found !== undefined) {
          matched.set(group.id, found);
          matchedIds.add(found.id);
        }
      }
    } else {
      const existing = await this.existingVendors(tx, scope.tenantId, panKeys, nameKeysWithoutPan);
      for (const group of groups) {
        const id =
          group.panKey !== null
            ? existing.byPan.get(group.panKey)
            : existing.byName.get(group.nameKey);
        if (id !== undefined) {
          matched.set(group.id, { id, merged: false });
          matchedIds.add(id);
        }
      }
    }

    const contactStates =
      type === 'customer'
        ? await this.customerContactStates(tx, scope.tenantId, [...matchedIds])
        : await this.vendorContactStates(tx, scope.tenantId, [...matchedIds]);
    const states = new Map<string, OrgState>();
    for (const group of groups) {
      const found = matched.get(group.id);
      const contact = found === undefined ? undefined : contactStates.get(found.id);
      states.set(group.id, {
        group,
        orgId: found?.id ?? null,
        merged: found?.merged ?? false,
        orgExists: found !== undefined,
        hasPrimary: contact?.hasPrimary ?? false,
        emails: new Set(contact?.emails ?? []),
        phones: new Set(contact?.phones ?? []),
        names: new Set(contact?.names ?? []),
      });
    }

    const out: PartyImportRow[] = [];
    for (const row of rows) {
      const values = { ...row.values };
      const group = rowGroup.get(row.line);
      const state = group === undefined ? undefined : states.get(group.id);
      if (group === undefined || state === undefined) {
        out.push(row);
        continue;
      }
      if (state.merged) {
        out.push({
          ...row,
          status: 'duplicate',
          issues: [{ column: null, message: ALREADY_EXISTS }],
        });
        continue;
      }
      const hasContact = (values.contact_name ?? '') !== '';
      if (!hasContact) {
        if (state.orgExists) {
          out.push({
            ...row,
            status: 'duplicate',
            issues: [{ column: null, message: ALREADY_EXISTS }],
          });
          continue;
        }
        state.orgExists = true;
        values.__group = group.id;
        out.push({ ...row, values });
        continue;
      }
      const contact = contactIdentity(values);
      if (contact !== null) {
        const set = keySetOf(state, contact.kind);
        if (contact.keys.some((key) => set.has(key))) {
          out.push({
            ...row,
            status: 'duplicate',
            issues: [{ column: null, message: ALREADY_EXISTS }],
          });
          continue;
        }
        for (const key of contact.keys) set.add(key);
      }
      state.orgExists = true;
      const requested = values.contact_is_primary ?? '';
      const primary = !state.hasPrimary && requested !== 'no';
      if (primary) state.hasPrimary = true;
      values.__group = group.id;
      if (state.orgId !== null) values.__org_id = state.orgId;
      values.__primary = primary ? 'yes' : 'no';
      out.push({ ...row, values });
    }
    return out;
  }
}
