// The unified 19-column party import (v0.8.0, 0981).
//   preview  parses the upload (.csv, .xlsx or .ods) with the ONE master 19-column schema (A:S), checks every line,
//            groups rows of the same organisation across party types (I-2: another party_type adds a role), marks the
//            lines whose contact already exists or adds nothing, adds Q-7 near-match warnings and stores the result as
//            a `previewed` batch (party_import_batches). Nothing else is written.
//   (a preview left uncommitted for 7 days is `expired` and its rows cleared by the worker, see party-import-expiry.sweeper)
//   commit   creates the valid lines of a batch in ONE transaction through PartiesService.createInTx (organization,
//            initial role and first contact), PartyRolesService.attachRoleInTx (role attach on an existing org, I-2)
//            and PartyContactsService.createInTx (contacts, phones, emails and email labels). Q-7 choices stored on
//            rows (resolution `new` | `attach` + targetPartyId) are revalidated at commit; no destructive UUID merge.
// Idempotent by construction: an organisation is matched by its PAN when the file gives one, otherwise its normalised
// name; a contact already on that organisation is a duplicate that is skipped, so uploading the same file again
// creates nothing. A committed batch is returned as it is when committed again. Concurrent commits of one tenant
// queue on an advisory lock, so two batches cannot both pass the match check for the same company.
// Tenancy: every lookup is by the caller's tenant; another tenant's PAN neither matches nor is revealed. The file is
// never stored (no bucket, no document row): only what was read from it is kept in the batch record.
import {
  CountryCodeSchema,
  parseEmailLabelsCell,
  parseEmailsCell,
  parsePhonesCell,
  PartyImportRowSchema,
  PARTY_IMPORT_COLUMNS,
  PARTY_IMPORT_MAX_BYTES,
  type PartyEmailInput,
  type PartyImportBatch,
  type PartyImportColumn,
  type PartyImportDetail,
  type PartyImportKind,
  type PartyImportRow,
  type PartyImportRowFields,
  type PartyKind,
  type PartyPhoneInput,
  type PartyRole,
  type PartyType,
  type PhoneLabel,
  type ResolvePartyImportRowBody,
} from '@bos/contracts';
import {
  parties,
  partyContacts,
  partyContactEmails,
  partyContactPhones,
  partyImportBatches,
  scoped,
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
import { PartyContactsService } from '../parties/party-contacts.service';
import { PartyRolesService } from '../parties/party-roles.service';
import { PartiesService } from '../parties/parties.service';
import {
  kindForCountry,
  normalizePan,
  normalizePartyName,
  panMatchKey,
} from '../parties/parties.normalize';
import { roleWritePermission } from '../parties/parties.shared';
import { PartyImportsCaller } from './party-imports.caller';
import { readPartyFile, type PartyImportFormat } from './party-import.files';
import { buildRows, countStatuses, PartyImportFileError } from './party-import.rules';

/** Injection token for a test clock; production falls back to the system time. */
export const PARTY_IMPORTS_CLOCK = Symbol('PARTY_IMPORTS_CLOCK');

type BatchRow = typeof partyImportBatches.$inferSelect;

const RowsSchema = z.array(PartyImportRowSchema);
const ALREADY_EXISTS = 'Already exists in this company, so it is skipped';
const SINGLE_KINDS = ['customer', 'vendor', 'partner'] as const satisfies readonly PartyType[];

const isPartyType = (value: string): value is PartyType =>
  (SINGLE_KINDS as readonly string[]).includes(value);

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

const PUBLIC_IMPORT_COLUMNS = new Set<string>(PARTY_IMPORT_COLUMNS);

const publicFieldsOf = (
  values: Record<string, string> | undefined,
): PartyImportRowFields | undefined => {
  if (values === undefined) return undefined;
  const out: Partial<Record<PartyImportColumn, string>> = {};
  for (const [key, value] of Object.entries(values)) {
    if (PUBLIC_IMPORT_COLUMNS.has(key)) out[key as PartyImportColumn] = value;
  }
  return out;
};

/** Single authoritative org grouping shared by `markExisting`, `resolve`, and `toDetail`. */
function groupValidRows(rows: readonly PartyImportRow[]): {
  groups: GroupInfo[];
  rowGroup: Map<number, GroupInfo>;
} {
  const groupsByName = new Map<string, GroupInfo[]>();
  const groupsByPan = new Map<string, GroupInfo>();
  const groups: GroupInfo[] = [];
  const rowGroup = new Map<number, GroupInfo>();
  for (const row of rows) {
    if (row.status !== 'valid') continue;
    const rawName = row.values?.legal_name ?? row.name;
    const rawPan = row.values?.pan_vat_no ?? row.pan ?? '';
    const nameKey = normalizePartyName(rawName);
    const panKey = panMatchKey(rawPan);
    let group = panKey === null ? undefined : groupsByPan.get(panKey);
    if (group === undefined && nameKey !== '') {
      const candidates = groupsByName.get(nameKey) ?? [];
      group = candidates.find(
        (candidate) => panKey === null || candidate.panKey === null || candidate.panKey === panKey,
      );
    }
    if (group === undefined) {
      group = { id: `line:${row.line}`, nameKey, panKey, firstLine: row.line };
      if (nameKey !== '') {
        const list = groupsByName.get(nameKey) ?? [];
        list.push(group);
        groupsByName.set(nameKey, list);
      }
      groups.push(group);
    }
    if (panKey !== null) {
      if (group.panKey === null) group.panKey = panKey;
      if (group.panKey === panKey) groupsByPan.set(panKey, group);
    }
    rowGroup.set(row.line, group);
  }
  return { groups, rowGroup };
}

/** The result page's rows: internal commit keys and raw `values` stay in the record; safe columns return as `fields`. */
const toDetail = (row: BatchRow): PartyImportDetail => {
  const parsed = RowsSchema.parse(row.rows);
  const { rowGroup } = groupValidRows(parsed);
  return {
    ...toBatch(row),
    rows: parsed.map(({ values, ...rest }) => {
      const fields = publicFieldsOf(values);
      const group = rowGroup.get(rest.line);
      return {
        ...rest,
        ...(fields === undefined ? {} : { fields }),
        ...(group === undefined ? {} : { groupLine: group.firstLine }),
      };
    }),
  };
};

const withoutValues = (row: PartyImportRow): PartyImportRow => {
  const { values: _values, ...rest } = row;
  return rest;
};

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

/** The stored email rows with their labels cell applied (one label per email address, I-1). */
const storedEmailInputs = (values: Record<string, string>): PartyEmailInput[] => {
  const emails = storedEmails(values.contact_emails);
  const parsedLabels = parseEmailLabelsCell(values.contact_email_labels ?? '');
  if (!parsedLabels.ok)
    throw new Error(`A stored import line has unreadable email labels: ${parsedLabels.message}`);
  const labels = parsedLabels.labels;
  if (labels.length > 0 && labels.length !== emails.length)
    throw new Error('A stored import line has email labels that do not match its emails');
  return emails.map((email, index) => {
    const label = labels[index];
    return label === undefined ? email : { ...email, label };
  });
};

/** I-1: a contact with a billing-labelled address receives invoices and payment reminders. */
const receivesBillingFrom = (emails: readonly PartyEmailInput[]): boolean =>
  emails.some((email) => email.label === 'billing');

/** The stored phone rows with their labels cell applied (one label per phone number). */
const storedPhoneInputs = (values: Record<string, string>): PartyPhoneInput[] => {
  const phones = storedPhones(values.contact_phones);
  const rawLabels = values.contact_phone_labels ?? '';
  const labels = rawLabels === '' ? [] : rawLabels.split(';');
  if (labels.length > 0 && labels.length !== phones.length)
    throw new Error('A stored import line has phone labels that do not match its phones');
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
  orgId: string | null;
  primaryLine: number | null;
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
  const name = normalizePartyName(values.contact_name ?? '');
  return name === '' ? null : { kind: 'name', keys: [name] };
}

/** The set on ContactState that a contact identity kind belongs to. */
const keySetOf = (state: ContactState, kind: 'email' | 'phone' | 'name'): Set<string> =>
  kind === 'email' ? state.emails : kind === 'phone' ? state.phones : state.names;

/** The party types present on the valid rows of a stored batch, for a `party` batch's per-role grants. */
function rowTypesOf(rawRows: unknown): Set<PartyType> {
  const types = new Set<PartyType>();
  const parsed = RowsSchema.safeParse(rawRows);
  if (!parsed.success) return types;
  for (const row of parsed.data) {
    const type = row.values?.party_type ?? '';
    if (isPartyType(type)) types.add(type);
  }
  return types;
}

@Injectable()
export class PartyImportsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly caller: PartyImportsCaller,
    private readonly parties: PartiesService,
    private readonly roles: PartyRolesService,
    private readonly contacts: PartyContactsService,
    private readonly audit: AuditService,
    @Optional() @Inject(PARTY_IMPORTS_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  // -------------------------------------------------------------------------------------------- permissions

  /** Staff only, and the grant of one role (customer.write / vendor.write / partners.write, in the acting entity). */
  private assertMayRole(role: PartyRole): void {
    const { principal } = this.caller.current();
    this.assertStaff(principal);
    this.authz.assert(roleWritePermission(role));
  }

  private hasRole(role: PartyRole): boolean {
    try {
      this.authz.assert(roleWritePermission(role));
      return true;
    } catch (error) {
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
  }

  private mayList(kind: PartyImportKind): boolean {
    return kind === 'party' ? SINGLE_KINDS.some((role) => this.hasRole(role)) : this.hasRole(kind);
  }

  private hasAnyWrite(): boolean {
    return SINGLE_KINDS.some((role) => this.hasRole(role));
  }

  private assertAnyWrite(): void {
    if (this.hasAnyWrite()) return;
    throw new ForbiddenException({
      code: 'forbidden',
      message: 'Forbidden',
      reason: 'no_permission',
    });
  }

  private assertMayTypes(types: Iterable<PartyType>): void {
    for (const type of types) this.assertMayRole(type);
  }

  /** A stored batch's own grants: its single kind, or every party type its valid rows carry for a `party` batch. */
  private assertMayBatch(batch: BatchRow): void {
    const { principal } = this.caller.current();
    this.assertStaff(principal);
    if (batch.kind !== 'party') {
      this.assertMayRole(batch.kind);
      return;
    }
    const types = rowTypesOf(batch.rows);
    if (types.size === 0) this.assertAnyWrite();
    else this.assertMayTypes(types);
  }

  private mayReadBatch(batch: BatchRow): boolean {
    if (batch.kind !== 'party') return this.mayList(batch.kind);
    const types = rowTypesOf(batch.rows);
    if (types.size === 0) return this.mayList('party');
    return [...types].every((type) => this.mayList(type));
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
    // each party type it holds (customer rows need customer.write, vendor rows vendor.write, partner rows
    // partners.write; a mixed file needs every grant its rows carry).
    if (!this.hasAnyWrite()) this.assertAnyWrite();
    if (bytes.byteLength > PARTY_IMPORT_MAX_BYTES)
      throw new PayloadTooLargeException({
        code: 'payload_too_large',
        message: 'The file is larger than 2 MB',
      });
    let rows: PartyImportRow[];
    let batchKind: PartyImportKind;
    try {
      const read = await readPartyFile(format, bytes);
      const types = new Set<PartyType>();
      for (const record of read.records) {
        const raw = (record.cells.party_type ?? '').trim().toLowerCase();
        const type = raw === '' ? 'customer' : raw;
        if (isPartyType(type)) types.add(type);
      }
      if (types.size > 0) {
        this.assertMayTypes(types);
        batchKind = types.size === 1 ? [...types][0]! : 'party';
      } else {
        batchKind = SINGLE_KINDS.find((kind) => this.hasRole(kind)) ?? 'party';
      }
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
      rows = await this.addNearMatches(tx, scope, rows);
      const counts = countStatuses(rows);
      const [row] = await tx
        .insert(partyImportBatches)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          kind: batchKind,
          status: 'previewed',
          fileName,
          ...counts,
          rows,
          createdBy: actor.id,
          createdAt: this.clock(),
        })
        .returning();
      await this.audit.record(tx, {
        action: 'party_import.previewed',
        entityType: 'party_import_batch',
        entityId: row!.id,
        after: { kind: batchKind, fileName, ...counts },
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
      this.assertMayBatch(batch);
      if (batch.status === 'committed') return toDetail(batch);
      // An expired preview holds no rows any more (migration 0185): there is nothing to create.
      if (batch.status === 'expired')
        throw new ConflictException({
          code: 'conflict',
          message:
            'This preview expired after 7 days without being imported. Upload the file again.',
        });
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`party-import:${scope.tenantId}`}, 0))`,
      );
      // Records may have been added since the preview and Q-7 targets may have changed: look again at commit.
      let rows: PartyImportRow[] = RowsSchema.parse(batch.rows);
      rows = await this.revalidateResolutions(tx, scope, rows);
      rows = await this.markExisting(tx, scope, rows);
      rows = await this.createValid(tx, scope, rows, now);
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

  /** POST /v1/imports/:id/resolution: persist the Q-7 merge/attach or new choice for one preview row. */
  async resolve(batchId: string, body: ResolvePartyImportRowBody): Promise<PartyImportDetail> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const [batch] = await tx
        .select()
        .from(partyImportBatches)
        .where(scoped(scope).where(partyImportBatches, eq(partyImportBatches.id, batchId)))
        .for('update');
      if (batch === undefined) throw batchNotFound();
      this.assertMayBatch(batch);
      if (batch.status === 'committed')
        throw new ConflictException({
          code: 'conflict',
          message: 'This import is already committed.',
        });
      if (batch.status === 'expired')
        throw new ConflictException({
          code: 'conflict',
          message:
            'This preview expired after 7 days without being imported. Upload the file again.',
        });
      const rows = RowsSchema.parse(batch.rows);
      const index = rows.findIndex((row) => row.line === body.line);
      if (index === -1)
        throw new BadRequestException({
          code: 'bad_request',
          message: 'That line is not part of this import.',
        });
      const row = rows[index]!;
      if (row.status !== 'valid')
        throw new ConflictException({
          code: 'conflict',
          message: 'Only a valid row can be given a merge or new choice.',
        });
      const { rowGroup } = groupValidRows(rows);
      const targetGroup = rowGroup.get(body.line);
      let resolvedTargetId: string | undefined;
      if (body.resolution === 'attach') {
        const targetId = body.targetPartyId;
        if (targetId === undefined)
          throw new BadRequestException({
            code: 'bad_request',
            message: 'choose the existing party to attach to',
          });
        const [target] = await tx
          .select({ id: parties.id })
          .from(parties)
          .where(and(eq(parties.tenantId, scope.tenantId), eq(parties.id, targetId)))
          .limit(1);
        if (target === undefined)
          throw new NotFoundException({
            code: 'not_found',
            message: 'The organization to attach to was not found',
          });
        resolvedTargetId = target.id;
      }
      // Keep every valid row for the same organization in sync so one decision never splits an org in two.
      const updatedLines: number[] = [];
      for (let i = 0; i < rows.length; i++) {
        const candidate = rows[i]!;
        if (candidate.status !== 'valid') continue;
        const candidateGroup = rowGroup.get(candidate.line);
        if (i !== index && (targetGroup === undefined || candidateGroup !== targetGroup)) continue;
        if (body.resolution === 'attach' && resolvedTargetId !== undefined) {
          rows[i] = { ...candidate, resolution: 'attach', targetPartyId: resolvedTargetId };
        } else {
          const { targetPartyId: _ignored, ...rest } = candidate;
          rows[i] = { ...rest, resolution: 'new' };
        }
        updatedLines.push(candidate.line);
      }
      const [updated] = await tx
        .update(partyImportBatches)
        .set({ rows })
        .where(
          scoped(scope).where(
            partyImportBatches,
            and(eq(partyImportBatches.id, batch.id), eq(partyImportBatches.status, 'previewed')),
          ),
        )
        .returning();
      if (updated === undefined)
        throw new ConflictException({
          code: 'conflict',
          message: 'This import changed; reload it and try again.',
        });
      await this.audit.record(tx, {
        action: 'party_import.resolved',
        entityType: 'party_import_batch',
        entityId: batch.id,
        after: {
          line: body.line,
          lines: updatedLines,
          resolution: body.resolution,
          ...(resolvedTargetId !== undefined ? { targetPartyId: resolvedTargetId } : {}),
        },
      });
      return toDetail(updated);
    });
  }

  private async revalidateResolutions(
    tx: DbTransaction,
    scope: TxScope,
    rows: PartyImportRow[],
  ): Promise<PartyImportRow[]> {
    const targetIds = new Set<string>();
    for (const row of rows) {
      if (row.status === 'valid' && row.resolution === 'attach' && row.targetPartyId !== undefined)
        targetIds.add(row.targetPartyId);
    }
    const existing = new Set<string>();
    if (targetIds.size > 0) {
      const found = await tx
        .select({ id: parties.id })
        .from(parties)
        .where(and(eq(parties.tenantId, scope.tenantId), inArray(parties.id, [...targetIds])));
      for (const row of found) existing.add(row.id);
    }
    return rows.map((row): PartyImportRow => {
      if (row.status !== 'valid') return row;
      if (row.resolution === 'new') {
        if (row.targetPartyId === undefined) return row;
        const { targetPartyId: _ignored, ...rest } = row;
        return rest;
      }
      if (row.resolution === 'attach') {
        if (row.targetPartyId === undefined || !existing.has(row.targetPartyId)) {
          return {
            ...withoutValues(row),
            status: 'error',
            issues: [
              {
                column: null,
                message: 'The organization chosen to attach to was not found in this company',
              },
            ],
          };
        }
      }
      return row;
    });
  }

  private async createValid(
    tx: DbTransaction,
    scope: TxScope,
    rows: PartyImportRow[],
    now: Date,
  ): Promise<PartyImportRow[]> {
    const actor = this.caller.current().actor;
    const out: PartyImportRow[] = [];
    const orgByGroup = new Map<string, string>();
    const createdPans = new Set<string>();

    const potentialPans = new Set<string>();
    for (const row of rows) {
      if (row.status !== 'valid' || row.values === undefined) continue;
      if (row.values.__org_id !== undefined) continue;
      const pan = (row.values.pan_vat_no ?? '').trim();
      if (pan !== '') potentialPans.add(normalizePan(pan));
    }
    const existingPans = new Set<string>();
    if (potentialPans.size > 0) {
      const found = await tx
        .select({ panVatNo: parties.panVatNo })
        .from(parties)
        .where(
          and(eq(parties.tenantId, scope.tenantId), inArray(parties.panVatNo, [...potentialPans])),
        );
      for (const row of found) if (row.panVatNo !== null) existingPans.add(row.panVatNo);
    }

    for (const row of rows) {
      if (row.status !== 'valid' || row.values === undefined) {
        out.push(row);
        continue;
      }
      const v = row.values;
      const type = v.party_type ?? '';
      if (!isPartyType(type)) {
        out.push({
          ...withoutValues(row),
          status: 'error',
          issues: [
            {
              column: 'party_type',
              message: 'party type must be one of customer, vendor, partner',
            },
          ],
        });
        continue;
      }
      const groupKey =
        v.__group ?? `group:${normalizePartyName(v.legal_name ?? '') || `line:${row.line}`}`;
      let recordId: string | undefined = v.__org_id ?? orgByGroup.get(groupKey);
      const hasContact = (v.contact_name ?? '') !== '';
      const isPrimary = v.__primary === 'yes';
      const pan = (v.pan_vat_no ?? '').trim();
      const emails = storedEmailInputs(v);
      const phones = storedPhoneInputs(v);
      const receivesBilling = receivesBillingFrom(emails);
      const contactCountry = CountryCodeSchema.parse(v.contact_country || v.country || 'NP');

      if (recordId === undefined) {
        const panKey = pan === '' ? '' : normalizePan(pan);
        if (panKey !== '' && (existingPans.has(panKey) || createdPans.has(panKey))) {
          out.push({
            ...withoutValues(row),
            status: 'error',
            issues: [
              {
                column: 'pan_vat_no',
                message:
                  'A party with this PAN or VAT number already exists; choose attach on its near match',
              },
            ],
          });
          continue;
        }
        const country = CountryCodeSchema.parse(v.country || 'NP');
        const kind = (v.kind || kindForCountry(country)) as PartyKind;
        const created = await this.parties.createInTx(
          tx,
          scope,
          { userId: actor.id },
          {
            legalName: v.legal_name!,
            ...(v.website ? { website: v.website } : {}),
            ...(pan !== '' ? { panVatNo: pan } : {}),
            ...(v.industry ? { industry: v.industry } : {}),
            kind,
            vatRegistered: v.vat_registered === 'yes',
            ...(v.address_line !== '' && v.address_city !== ''
              ? { addressLine: v.address_line, addressCity: v.address_city }
              : {}),
            country,
            ...(v.default_currency
              ? { defaultCurrency: v.default_currency as 'NPR' | 'INR' | 'USD' }
              : {}),
            roles: [type],
            contact: {
              fullName: v.contact_name!,
              ...(v.contact_title ? { title: v.contact_title } : {}),
              ...(emails.length > 0 ? { emails } : {}),
              country: contactCountry,
              phones,
              receivesBilling,
              receivesProcurement: false,
              portalContact: false,
            },
          },
          now,
        );
        recordId = created.id;
        orgByGroup.set(groupKey, recordId);
        if (panKey !== '') createdPans.add(panKey);
        out.push({ ...row, status: 'created', recordId });
        continue;
      }

      await this.roles.attachRoleInTx(tx, scope, { userId: actor.id }, recordId, type, now);
      if (hasContact) {
        await this.contacts.createInTx(
          tx,
          scope,
          recordId,
          {
            fullName: v.contact_name!,
            ...(v.contact_title ? { title: v.contact_title } : {}),
            ...(emails.length > 0 ? { emails } : {}),
            country: contactCountry,
            phones,
            isPrimary,
            receivesBilling,
            receivesProcurement: false,
            portalContact: false,
          },
          now,
        );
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
    this.assertMayBatch(row);
    return toDetail(row);
  }

  /** The newest imports of the acting entity, for the kinds the caller may import. */
  async list(kind?: PartyImportKind): Promise<PartyImportBatch[]> {
    const { scope, actor, principal } = this.caller.current();
    this.assertStaff(principal);
    const requested: readonly PartyImportKind[] =
      kind === undefined ? [...SINGLE_KINDS, 'party'] : [kind];
    const kinds = requested.filter((candidate) => this.mayList(candidate));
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
        return rows.filter((row) => this.mayReadBatch(row)).map(toBatch);
      },
      READ_ONLY,
    );
  }

  // ---------------------------------------------------------------------------------------- existing records

  /**
   * The contact keys and primary flag already stored for each party in `partyIds` (live contacts, their emails and
   * numbers). Every id is a key of the result.
   */
  private async loadContactStates(
    tx: DbTransaction,
    tenantId: string,
    partyIds: readonly string[],
  ): Promise<Map<string, ContactState>> {
    const states = new Map<string, ContactState>(partyIds.map((id) => [id, emptyContactState()]));
    if (partyIds.length === 0) return states;
    const contacts = await tx
      .select({
        id: partyContacts.id,
        partyId: partyContacts.partyId,
        fullName: partyContacts.fullName,
        emailNorm: partyContacts.emailNorm,
        isPrimary: partyContacts.isPrimary,
      })
      .from(partyContacts)
      .where(
        and(
          eq(partyContacts.tenantId, tenantId),
          inArray(partyContacts.partyId, [...partyIds]),
          isNull(partyContacts.removedAt),
        ),
      );
    const contactIds = contacts.map((contact) => contact.id);
    const emailRows =
      contactIds.length === 0
        ? []
        : await tx
            .select({
              contactId: partyContactEmails.contactId,
              email: partyContactEmails.emailNorm,
            })
            .from(partyContactEmails)
            .where(
              and(
                eq(partyContactEmails.tenantId, tenantId),
                inArray(partyContactEmails.contactId, contactIds),
              ),
            );
    const phoneRows =
      contactIds.length === 0
        ? []
        : await tx
            .select({
              contactId: partyContactPhones.contactId,
              e164: partyContactPhones.e164,
            })
            .from(partyContactPhones)
            .where(
              and(
                eq(partyContactPhones.tenantId, tenantId),
                inArray(partyContactPhones.contactId, contactIds),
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
      const state = states.get(contact.partyId);
      if (state === undefined) continue;
      if (contact.isPrimary) state.hasPrimary = true;
      const name = normalizePartyName(contact.fullName);
      if (name !== '') state.names.add(name);
      if (contact.emailNorm !== null) state.emails.add(contact.emailNorm);
      for (const email of emailByContact.get(contact.id) ?? []) state.emails.add(email);
      for (const phone of phoneByContact.get(contact.id) ?? []) state.phones.add(phone);
    }
    return states;
  }

  /**
   * Marks the lines whose organisation already exists by contact, across every party type. A row is a duplicate only
   * when the same contact is already on that organisation (same email, else phone, else name); repeated rows for one
   * organisation become additional contacts and roles. Q-7 choices on the row route it to the chosen target (`attach`)
   * or a new organisation (`new`). Valid rows get their group key, matched organisation and effective primary flag in
   * `values` for commit; internal keys are never returned to the screen.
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

    // Pre-pass: group valid rows by organisation (same normalised legal name, or same PAN) across party types.
    const { groups, rowGroup } = groupValidRows(cleaned.filter((row) => row.values !== undefined));
    if (groups.length === 0) return cleaned;

    // Existing organisations of the tenant, matched by PAN (R-1) or exact normalised legal name (Q-7 / I-2).
    const existingRows = await tx
      .select({
        id: parties.id,
        legalName: parties.legalName,
        panVatNo: parties.panVatNo,
      })
      .from(parties)
      .where(eq(parties.tenantId, scope.tenantId))
      .orderBy(asc(parties.createdAt), asc(parties.id));
    const byPan = new Map<string, string>();
    const byName = new Map<string, string>();
    for (const existing of existingRows) {
      if (existing.panVatNo !== null) {
        const key = panMatchKey(existing.panVatNo);
        if (key !== null && !byPan.has(key)) byPan.set(key, existing.id);
      }
      const name = normalizePartyName(existing.legalName);
      if (name !== '' && !byName.has(name)) byName.set(name, existing.id);
    }
    const groupMatch = new Map<string, string>();
    for (const group of groups) {
      const found = group.panKey !== null ? byPan.get(group.panKey) : byName.get(group.nameKey);
      if (found !== undefined) groupMatch.set(group.id, found);
    }

    // Contact state loaded once for every existing party the batch may touch (exact matches and Q-7 targets).
    const candidateIds = new Set<string>(groupMatch.values());
    for (const row of cleaned) {
      if (row.status === 'valid' && row.resolution === 'attach' && row.targetPartyId !== undefined)
        candidateIds.add(row.targetPartyId);
    }
    const dbStates = await this.loadContactStates(tx, scope.tenantId, [...candidateIds]);
    const usedStates = new Map<string, OrgState>();

    const out: PartyImportRow[] = [];
    for (const row of cleaned) {
      if (row.status !== 'valid' || row.values === undefined) {
        out.push(row);
        continue;
      }
      const values = { ...row.values };
      const group = rowGroup.get(row.line);
      if (group === undefined) {
        out.push(row);
        continue;
      }
      let orgKey: string;
      let dbPartyId: string | null = null;
      if (row.resolution === 'attach' && row.targetPartyId !== undefined) {
        dbPartyId = row.targetPartyId;
        orgKey = `org:${row.targetPartyId}`;
      } else if (row.resolution === 'new') {
        orgKey = `new:${group.id}`;
      } else {
        const matched = groupMatch.get(group.id) ?? null;
        dbPartyId = matched;
        orgKey = matched !== null ? `org:${matched}` : `file:${group.id}`;
      }
      const isExistingOrg = dbPartyId !== null;
      let state = usedStates.get(orgKey);
      if (state === undefined) {
        const dbState = dbPartyId !== null ? dbStates.get(dbPartyId) : undefined;
        state = {
          orgId: dbPartyId,
          hasPrimary: dbState?.hasPrimary ?? false,
          primaryLine: null,
          emails: new Set(dbState?.emails ?? []),
          phones: new Set(dbState?.phones ?? []),
          names: new Set(dbState?.names ?? []),
        };
        usedStates.set(orgKey, state);
      }

      const contact = contactIdentity(values);
      if (contact !== null) {
        const set = keySetOf(state, contact.kind);
        if (contact.keys.some((key) => set.has(key))) {
          out.push({
            ...withoutValues(row),
            status: 'duplicate',
            issues: [{ column: null, message: ALREADY_EXISTS }],
          });
          continue;
        }
        for (const key of contact.keys) set.add(key);
      }
      const requested = values.contact_is_primary ?? '';
      if (requested === 'yes' && state.primaryLine !== null) {
        out.push({
          ...withoutValues(row),
          status: 'error',
          issues: [
            {
              column: 'contact_is_primary',
              message: `Only one contact per organization can be primary (line ${state.primaryLine} already is)`,
            },
          ],
        });
        continue;
      }
      // A new organisation's first contact is primary (Q-3); an existing organisation keeps its primary and only
      // takes another when it has none and the row did not say no.
      const primary = isExistingOrg ? !state.hasPrimary && requested !== 'no' : !state.hasPrimary;
      if (primary) {
        state.hasPrimary = true;
        state.primaryLine = row.line;
      }
      values.__group = orgKey;
      if (dbPartyId !== null) values.__org_id = dbPartyId;
      values.__primary = primary ? 'yes' : 'no';
      out.push({ ...row, values });
    }
    return out;
  }

  /** Q-7: the existing parties that may be the same organisation (same PAN, email domain or similar name). */
  private async addNearMatches(
    tx: DbTransaction,
    scope: TxScope,
    rows: PartyImportRow[],
  ): Promise<PartyImportRow[]> {
    const out: PartyImportRow[] = [];
    for (const row of rows) {
      if (row.status !== 'valid' || row.values === undefined) {
        out.push(row);
        continue;
      }
      const values = row.values;
      const emails = storedEmails(values.contact_emails).map((email) => email.email);
      const panValue = values.pan_vat_no ?? '';
      const matches = await this.parties.findNearMatches(tx, scope.tenantId, {
        legalName: values.legal_name ?? '',
        panVatNo: panValue === '' ? null : panValue,
        emails,
        ...(values.__org_id !== undefined ? { excludePartyId: values.__org_id } : {}),
        limit: 10,
      });
      out.push(matches.length > 0 ? { ...row, nearMatches: matches } : row);
    }
    return out;
  }
}
