// ContractDraftingService (C14): create a contract from an accepted quotation version or from a customer and a
// contract template, edit the clauses of a draft, discard the first draft, and revise a decided version.
// Serves the lane rules:
// - "commercial values cannot be edited on the contract": amounts, currency and merged values are copied from the
//   accepted quotation version once, at creation, and revise copies them on; the edit body has none of them;
// - "one live contract per quotation": checked under the quotation version's row lock, with the partial unique index
//   as the backstop (contractDbError maps its 23505);
// - "every change is audited": each command writes its audit row in its transaction, under withIdempotency, so a
//   retry with the same key changes nothing twice.
// Create, in one transaction: withTx -> withIdempotency -> lock the quotation version -> checks -> template snapshot
// -> number (NumberingService) -> contract row -> version row -> current_version_id (deferred FK, checked at commit).
import {
  COMMERCIAL_CONTRACT_TYPES,
  type ContractClause,
  type ContractDto,
  type ContractMergedValues,
  type ContractType,
  type CreateContractBody,
  PaymentMilestoneSchema,
  type ReviseContractBody,
  richTextToPlain,
  SETTINGS,
  type SubmitContractVersionBody,
  TemplateSnapshotSchema,
  trimPercent,
  type UpdateContractVersionBody,
  renderMerge,
  unknownMergeFields,
} from '@bos/contracts';
import {
  contracts,
  contractVersions,
  customers,
  organizations,
  parties,
  partyContacts,
  paymentTerms,
  quotations,
  quotationVersions,
} from '@bos/db';
import {
  type CustomerDateFormat,
  DEFAULT_CUSTOMER_DATE_FORMAT,
  DEFAULT_NUMBER_SYSTEMS,
  formatMoney,
  type NumberSystem,
} from '@bos/locale';
import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import { and, eq, ne } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { scopeWhereFor } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../platform/db/idempotency';
import { withTx, type TxScope } from '../../platform/db/tx';
import { RecordEditors } from '../../platform/sod/record-editors';
import { NumberingService } from '../../platform/settings/numbering.service';
import { SettingsService } from '../../platform/settings/settings.service';
import { customerVisibleWhere } from '../customers/customer-read-scope';
import { DocumentTemplatesService } from '../document-templates/document-templates.service';
import { templateRow } from '../document-templates/template-read';
import { termNameFor } from '../quotations/approval/payment-term-snapshot';
import { paymentScheduleAmounts } from '../quotations/drafting/payment-schedule';
import {
  buildDocumentStyleSnapshot,
  buildIssuer,
  IssuerIncompleteError,
} from '../quotations/render/issuer';
import { addressParts } from '../quotations/render/layouts/shared';
import {
  clausesEqual,
  clausesFromTemplate,
  type ContractMergeInput,
  contractMergeValues,
} from './contract-clauses';
import {
  contractDbError,
  contractExistsForQuotation,
  contractNotFound,
  notRevisable,
  quotationNotAccepted,
  staleVersion,
  templateNotPublished,
  templateTypeMismatch,
  unknownMergeField,
  versionLive,
  versionNotEditable,
} from './contracts.errors';
import {
  assertStaff,
  CONTRACT_SERIES,
  ContractsCaller,
  CONTRACTS_CLOCK,
  ContractsService,
  EDITABLE_VERSION_STATUSES,
  REVISABLE_VERSION_STATUSES,
} from './contracts.service';

const COMMERCIAL: ReadonlySet<string> = new Set(COMMERCIAL_CONTRACT_TYPES);
/** Version statuses that block a revise because a version is still in progress. */
const LIVE_VERSION_STATUSES: ReadonlySet<string> = new Set([
  'draft',
  'pending_approval',
  'returned',
  'out_for_signature',
]);

/** Inserts and rethrows a unique-index race as its 409. */
async function guarded<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    throw contractDbError(error) ?? error;
  }
}

interface QuotationSource {
  quotationId: string;
  customerPartyId: string;
  contactId: string | null;
  number: string;
  revisionNo: number;
  scope: string | null;
  paymentSchedule: unknown;
  paymentTermId: string | null;
  paymentTermSnapshot: unknown;
  currency: 'NPR' | 'INR' | 'USD';
  total: string;
  amountNpr: string | null;
}

@Injectable()
export class ContractDraftingService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: ContractsCaller,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly settings: SettingsService,
    private readonly templates: DocumentTemplatesService,
    private readonly contracts: ContractsService,
    @Optional()
    @Inject(CONTRACTS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async create(body: CreateContractBody, idempotencyKey: string): Promise<ContractDto> {
    const { scope, actor, principal } = this.caller.current();
    assertStaff(principal);
    const done = await withTx(this.db, scope, actor, (tx) =>
      withIdempotency(tx, { command: 'contract.create', key: idempotencyKey, body }, async () => ({
        status: 201,
        response: await this.createInTx(tx, scope, principal, body),
      })),
    );
    return done.response;
  }

  private async createInTx(
    tx: DbTransaction,
    scope: TxScope,
    p: Principal,
    body: CreateContractBody,
  ): Promise<ContractDto> {
    const now = this.clock();
    const commercial = COMMERCIAL.has(body.contractType);

    let quotation: QuotationSource | null = null;
    let customerPartyId: string;
    let contactId: string | null;
    if (commercial) {
      quotation = await this.acceptedQuotation(tx, scope, p, body.quotationVersionId ?? '');
      customerPartyId = quotation.customerPartyId;
      contactId = body.contactId ?? quotation.contactId;
    } else {
      customerPartyId = body.customerId ?? '';
      contactId = body.contactId ?? null;
    }

    const [customer] = await tx
      .select({
        legalName: parties.legalName,
        panVatNo: parties.panVatNo,
        addressLine: parties.addressLine,
        addressCity: parties.addressCity,
      })
      .from(parties)
      .innerJoin(
        customers,
        and(eq(customers.tenantId, parties.tenantId), eq(customers.id, parties.id)),
      )
      .where(
        and(
          eq(parties.tenantId, scope.tenantId),
          eq(parties.id, customerPartyId),
          // A blank contract names its customer directly, so the caller must be able to see that customer. A
          // commercial one takes the customer of a quotation the caller already reached in scope.
          commercial
            ? undefined
            : customerVisibleWhere(p, customers, 'customer.read', scope.tenantId),
        ),
      )
      .limit(1);
    if (customer === undefined) throw contractNotFound('Customer not found');

    let contact: { name: string; email: string | null } | null = null;
    if (contactId !== null) {
      const [row] = await tx
        .select({
          name: partyContacts.fullName,
          email: partyContacts.emailNorm,
        })
        .from(partyContacts)
        .where(
          and(
            eq(partyContacts.tenantId, scope.tenantId),
            eq(partyContacts.id, contactId),
            eq(partyContacts.partyId, customerPartyId),
          ),
        )
        .limit(1);
      if (row === undefined) throw contractNotFound('Contact not found');
      contact = row;
    }

    const snapshot = await this.templateSnapshot(tx, scope, body.contractType, body.templateId);
    const { number, seq, fiscalYear } = await this.numbering.issue(tx, CONTRACT_SERIES, now);

    const input = await this.mergeInput(tx, scope, now, {
      contractNumber: number,
      body,
      customer,
      contact,
      quotation,
    });
    const mergedValues = contractMergeValues(input);
    const clauses = clausesFromTemplate(snapshot, mergedValues);
    if (clauses.length === 0) throw templateNotPublished('The template has no text.');

    const [created] = await guarded(
      tx
        .insert(contracts)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          number,
          seq,
          fiscalYear,
          contractType: body.contractType,
          customerPartyId,
          contactId,
          quotationId: quotation?.quotationId ?? null,
          title: body.title,
          status: 'draft',
          effectiveFrom: body.effectiveFrom,
          effectiveTo: body.effectiveTo,
          ownerUserId: p.userId,
          // The owner's department in the acting entity (the membership's, as scopeWhereFor reads it).
          departmentId: p.departmentId,
          createdBy: p.userId,
        })
        .returning({ id: contracts.id }),
    );
    const contractId = created!.id;
    const [version] = await guarded(
      tx
        .insert(contractVersions)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          contractId,
          versionNo: 1,
          status: 'draft',
          quotationVersionId: commercial ? (body.quotationVersionId ?? null) : null,
          templateId: snapshot.templateId,
          templateSnapshot: snapshot,
          clauses,
          mergedValues,
          clausesEdited: false,
          currency: quotation?.currency ?? null,
          amount: quotation?.total ?? null,
          amountNpr: quotation?.amountNpr ?? null,
          createdBy: p.userId,
        })
        .returning({ id: contractVersions.id }),
    );
    // Same transaction as the inserts: no version bump. The two-way FK is checked at commit.
    await tx
      .update(contracts)
      .set({ currentVersionId: version!.id })
      .where(and(eq(contracts.tenantId, scope.tenantId), eq(contracts.id, contractId)));
    await this.audit.record(tx, {
      action: 'contract.created',
      entityType: 'contracts',
      entityId: contractId,
      after: {
        number,
        contractType: body.contractType,
        quotationVersionId: body.quotationVersionId ?? null,
        templateId: snapshot.templateId,
      },
    });
    return this.contracts.detailInTx(tx, p, contractId);
  }

  /** The accepted quotation version in the caller's quotation.read scope, locked FOR UPDATE; 404 or 409 otherwise. */
  private async acceptedQuotation(
    tx: DbTransaction,
    scope: TxScope,
    p: Principal,
    quotationVersionId: string,
  ): Promise<QuotationSource> {
    // Lock the version row on its own (a locked joined select names the schema-qualified table, which Postgres refuses).
    const [locked] = await tx
      .select({ id: quotationVersions.id })
      .from(quotationVersions)
      .where(
        and(
          eq(quotationVersions.tenantId, scope.tenantId),
          eq(quotationVersions.organizationId, scope.organizationId),
          eq(quotationVersions.id, quotationVersionId),
        ),
      )
      .for('update');
    if (locked === undefined) throw contractNotFound('Quotation version not found');
    const [row] = await tx
      .select({
        quotationId: quotations.id,
        customerPartyId: quotations.customerPartyId,
        number: quotations.number,
        status: quotationVersions.status,
        contactId: quotationVersions.contactId,
        revisionNo: quotationVersions.revisionNo,
        scope: quotationVersions.scope,
        paymentSchedule: quotationVersions.paymentSchedule,
        paymentTermId: quotationVersions.paymentTermId,
        paymentTermSnapshot: quotationVersions.paymentTermSnapshot,
        currency: quotationVersions.currency,
        total: quotationVersions.total,
        amountNpr: quotationVersions.amountNpr,
      })
      .from(quotationVersions)
      .innerJoin(
        quotations,
        and(
          eq(quotations.tenantId, quotationVersions.tenantId),
          eq(quotations.organizationId, quotationVersions.organizationId),
          eq(quotations.id, quotationVersions.quotationId),
        ),
      )
      .where(
        and(
          scopeWhereFor(p, quotations, 'quotation.read'),
          eq(quotationVersions.id, quotationVersionId),
        ),
      )
      .limit(1);
    if (row === undefined) throw contractNotFound('Quotation version not found');
    if (row.status !== 'accepted') throw quotationNotAccepted();
    const [existing] = await tx
      .select({ id: contracts.id })
      .from(contracts)
      .where(
        and(
          eq(contracts.tenantId, scope.tenantId),
          eq(contracts.organizationId, scope.organizationId),
          eq(contracts.quotationId, row.quotationId),
          ne(contracts.status, 'cancelled'),
        ),
      )
      .limit(1);
    if (existing !== undefined) throw contractExistsForQuotation();
    // An accepted quotation always names its customer.
    if (row.customerPartyId === null) throw quotationNotAccepted();
    return {
      ...row,
      customerPartyId: row.customerPartyId,
      currency: row.currency as QuotationSource['currency'],
    };
  }

  /** The published contract template of this type (the given one, else the entity default), frozen now. */
  private async templateSnapshot(
    tx: DbTransaction,
    scope: TxScope,
    contractType: ContractType,
    templateId: string | undefined,
  ) {
    const id =
      templateId ?? (await this.templates.defaultTemplate(tx, scope, 'contract', contractType))?.id;
    if (id === undefined) throw templateNotPublished();
    const row = await templateRow(tx, scope, id);
    if (row === undefined || row.status !== 'published') throw templateNotPublished();
    if (row.documentType !== 'contract' || row.contractType !== contractType) {
      throw templateTypeMismatch();
    }
    return this.templates.snapshotOf(tx, scope, id);
  }

  /** What the merge fields are filled from: the customer, contact, issuing entity, quotation and the settings now. */
  private async mergeInput(
    tx: DbTransaction,
    scope: TxScope,
    now: Date,
    parts: {
      contractNumber: string;
      body: CreateContractBody;
      customer: {
        legalName: string;
        panVatNo: string | null;
        addressLine: string | null;
        addressCity: string | null;
      };
      contact: { name: string; email: string | null } | null;
      quotation: QuotationSource | null;
    },
  ): Promise<ContractMergeInput> {
    const [org] = await tx
      .select({ legalName: organizations.legalName })
      .from(organizations)
      .where(
        and(eq(organizations.tenantId, scope.tenantId), eq(organizations.id, scope.organizationId)),
      )
      .limit(1);
    const legalName = org?.legalName ?? '';
    const issuer = await this.issuerOf(scope, legalName);
    const style = await buildDocumentStyleSnapshot(this.settings, scope, now);
    const q = parts.quotation;
    const currency = q?.currency ?? 'NPR';
    const numberSystem: NumberSystem =
      style.numberSystems?.[currency] ?? style.numberSystem ?? DEFAULT_NUMBER_SYSTEMS[currency];
    const dateFormat: CustomerDateFormat = style.dateFormat ?? DEFAULT_CUSTOMER_DATE_FORMAT;
    const { body, customer } = parts;
    return {
      contractNumber: parts.contractNumber,
      title: body.title,
      contractType: body.contractType,
      effectiveFrom: body.effectiveFrom,
      effectiveTo: body.effectiveTo,
      customer: {
        legalName: customer.legalName,
        address: [customer.addressLine, customer.addressCity].filter(Boolean).join(', '),
        panVatNo: customer.panVatNo,
      },
      contact: parts.contact,
      issuer: {
        legalName,
        address: issuer.address,
        panVatNo: style.profile.panVatNo ?? issuer.panVatNo,
        signatoryName: style.profile.signatoryName ?? null,
        signatoryTitle: style.profile.signatoryTitle ?? null,
      },
      quotation:
        q === null
          ? null
          : {
              number: `${q.number} Rev ${q.revisionNo}`,
              // Stored as the editor's rich text; a clause is plain text.
              scope: q.scope === null ? null : richTextToPlain(q.scope),
              paymentSchedule: paymentScheduleAmounts(
                q.total,
                PaymentMilestoneSchema.array().parse(q.paymentSchedule),
              )
                .map(
                  (m) =>
                    `${m.label} ${trimPercent(m.percent)}%: ${formatMoney(m.amount, q.currency, {
                      numberSystems: {
                        ...DEFAULT_NUMBER_SYSTEMS,
                        [q.currency]: numberSystem,
                      },
                    })}`,
                )
                .join('; '),
              paymentTerms: await this.paymentTermName(
                tx,
                scope,
                q.paymentTermId,
                q.paymentTermSnapshot,
              ),
              currency: q.currency,
              total: q.total,
            },
      numberSystem,
      dateFormat,
    };
  }

  /** The issuer's address and PAN/VAT number; an entity with no address set prints none (not an error here). */
  private async issuerOf(
    scope: TxScope,
    legalName: string,
  ): Promise<{ address: string; panVatNo: string | null }> {
    try {
      const issuer = await buildIssuer(this.settings, scope, legalName);
      const address = SETTINGS['entity.address'].parse(issuer.address);
      return {
        address: address === null ? '' : addressParts(address).join(', '),
        panVatNo: issuer.panVatNo,
      };
    } catch (error) {
      if (!(error instanceof IssuerIncompleteError)) throw error;
      const pan = SETTINGS['entity.pan_vat_no'].safeParse(
        await this.settings.get(scope, 'entity.pan_vat_no'),
      );
      return { address: '', panVatNo: pan.success ? pan.data : null };
    }
  }

  private async paymentTermName(
    tx: DbTransaction,
    scope: TxScope,
    paymentTermId: string | null,
    snapshot: unknown,
  ): Promise<string> {
    // The term frozen on the accepted version wins (0871), so a term renamed after acceptance cannot change the
    // contract's wording without an approval. Versions accepted before 0871 fall back to the live term.
    const frozen = termNameFor(snapshot, null);
    if (frozen !== null) return frozen.name;
    if (paymentTermId === null) return '';
    const [row] = await tx
      .select({ name: paymentTerms.name })
      .from(paymentTerms)
      .where(and(eq(paymentTerms.tenantId, scope.tenantId), eq(paymentTerms.id, paymentTermId)))
      .limit(1);
    return row?.name ?? '';
  }

  async update(
    contractId: string,
    versionId: string,
    body: UpdateContractVersionBody,
    idempotencyKey: string,
  ): Promise<ContractDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    const done = await withTx(this.db, scope, actor, (tx) =>
      withIdempotency(
        tx,
        {
          command: 'contract.update',
          key: idempotencyKey,
          body: { contractId, versionId, ...body },
        },
        async () => {
          const now = this.clock();
          const { contract, version } = await this.contracts.loadForWrite(
            tx,
            p,
            contractId,
            versionId,
            'contract.draft',
          );
          if (
            version === null ||
            !EDITABLE_VERSION_STATUSES.has(version.status) ||
            contract.currentVersionId !== version.id
          ) {
            throw versionNotEditable();
          }
          const unknown = [
            ...new Set(body.clauses.flatMap((c) => unknownMergeFields(c.body, 'contract'))),
          ];
          if (unknown.length > 0) throw unknownMergeField(unknown);
          const values = version.mergedValues as ContractMergedValues;
          const merged: ContractClause[] = body.clauses.map((c) => ({
            ...c,
            body: renderMerge(c.body, values),
          }));
          const generated = clausesFromTemplate(
            TemplateSnapshotSchema.parse(version.templateSnapshot),
            values,
          );

          const effectiveFrom =
            body.effectiveFrom === undefined ? contract.effectiveFrom : body.effectiveFrom;
          const effectiveTo =
            body.effectiveTo === undefined ? contract.effectiveTo : body.effectiveTo;
          if (effectiveFrom !== null && effectiveTo !== null && effectiveTo < effectiveFrom) {
            throw new BadRequestException('effectiveTo: the end is before the start');
          }

          // A title/date edit changes the agreed wording even if the clause fields themselves did not change.
          const mergedValuesEdited =
            version.mergedValuesEdited ||
            (body.title !== undefined && body.title !== contract.title) ||
            effectiveFrom !== contract.effectiveFrom ||
            effectiveTo !== contract.effectiveTo;
          const clausesEdited = mergedValuesEdited || !clausesEqual(merged, generated);

          await updateVersioned(tx, contractVersions, version.id, body.expectedVersion, {
            clauses: merged,
            clausesEdited,
            mergedValuesEdited,
            // A new text needs a new PDF: the old render is of the text that was returned.
            renderState: 'none',
            renderAttempts: 0,
            renderedDocumentId: null,
            renderedSha256: null,
            contentSha256: null,
            updatedAt: now,
          });
          await RecordEditors.note(tx, scope, 'contract_version', version.id, p.userId);
          if (
            body.title !== undefined ||
            body.effectiveFrom !== undefined ||
            body.effectiveTo !== undefined
          ) {
            await updateVersioned(tx, contracts, contract.id, contract.version, {
              ...(body.title === undefined ? {} : { title: body.title }),
              ...(body.effectiveFrom === undefined ? {} : { effectiveFrom: body.effectiveFrom }),
              ...(body.effectiveTo === undefined ? {} : { effectiveTo: body.effectiveTo }),
              updatedAt: now,
            });
          }
          await this.audit.record(tx, {
            action: 'contract_version.edited',
            entityType: 'contract_versions',
            entityId: version.id,
            meta: { clausesEdited },
          });
          return {
            status: 200,
            response: await this.contracts.detailInTx(tx, p, contract.id),
          };
        },
      ),
    );
    return done.response;
  }

  async discard(
    contractId: string,
    versionId: string,
    body: SubmitContractVersionBody,
    idempotencyKey: string,
  ): Promise<ContractDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    const done = await withTx(this.db, scope, actor, (tx) =>
      withIdempotency(
        tx,
        {
          command: 'contract.discard',
          key: idempotencyKey,
          body: { contractId, versionId, ...body },
        },
        async () => {
          const now = this.clock();
          const { contract, version } = await this.contracts.loadForWrite(
            tx,
            p,
            contractId,
            versionId,
            'contract.draft',
          );
          // Only the first draft: discarding a revision would need the superseded version's old status back.
          if (
            version === null ||
            !EDITABLE_VERSION_STATUSES.has(version.status) ||
            version.versionNo !== 1
          ) {
            throw versionNotEditable();
          }
          await updateVersioned(tx, contractVersions, version.id, body.expectedVersion, {
            status: 'discarded',
            updatedAt: now,
          });
          await updateVersioned(tx, contracts, contract.id, contract.version, {
            status: 'cancelled',
            updatedAt: now,
          });
          await this.audit.record(tx, {
            action: 'contract_version.discarded',
            entityType: 'contract_versions',
            entityId: version.id,
          });
          await this.audit.record(tx, {
            action: 'contract.cancelled',
            entityType: 'contracts',
            entityId: contract.id,
            before: { status: contract.status },
            after: { status: 'cancelled' },
          });
          return {
            status: 200,
            response: await this.contracts.detailInTx(tx, p, contract.id),
          };
        },
      ),
    );
    return done.response;
  }

  async revise(
    contractId: string,
    body: ReviseContractBody,
    idempotencyKey: string,
  ): Promise<ContractDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    const done = await withTx(this.db, scope, actor, (tx) =>
      withIdempotency(
        tx,
        {
          command: 'contract.revise',
          key: idempotencyKey,
          body: { contractId, ...body },
        },
        async () => {
          const now = this.clock();
          const { contract } = await this.contracts.loadForWrite(
            tx,
            p,
            contractId,
            null,
            'contract.draft',
          );
          if (contract.version !== body.expectedVersion) throw staleVersion();
          if (contract.status === 'terminated' || contract.status === 'cancelled') {
            throw notRevisable();
          }
          const { version: current } = await this.contracts.loadForWrite(
            tx,
            p,
            contractId,
            contract.currentVersionId,
            'contract.draft',
          );
          if (current === null) throw contractNotFound();
          if (LIVE_VERSION_STATUSES.has(current.status)) throw versionLive();
          if (!REVISABLE_VERSION_STATUSES.has(current.status)) throw notRevisable();

          // Superseded first: an approved version is live, so the new draft would hit contract_versions_one_live_idx.
          await updateVersioned(tx, contractVersions, current.id, current.version, {
            status: 'superseded',
            updatedAt: now,
          });
          const [created] = await guarded(
            tx
              .insert(contractVersions)
              .values({
                tenantId: current.tenantId,
                organizationId: current.organizationId,
                contractId: contract.id,
                versionNo: current.versionNo + 1,
                status: 'draft',
                quotationVersionId: current.quotationVersionId,
                templateId: current.templateId,
                templateSnapshot: current.templateSnapshot,
                clauses: current.clauses,
                mergedValues: current.mergedValues,
                clausesEdited: current.clausesEdited,
                mergedValuesEdited: current.mergedValuesEdited,
                changeReason: body.reason,
                currency: current.currency,
                amount: current.amount,
                amountNpr: current.amountNpr,
                createdBy: p.userId,
              })
              .returning({ id: contractVersions.id }),
          );
          await updateVersioned(tx, contracts, contract.id, body.expectedVersion, {
            currentVersionId: created!.id,
            updatedAt: now,
          });
          await this.audit.record(tx, {
            action: 'contract.revised',
            entityType: 'contracts',
            entityId: contract.id,
            meta: {
              fromVersionNo: current.versionNo,
              toVersionNo: current.versionNo + 1,
              reason: body.reason,
            },
          });
          return {
            status: 201,
            response: await this.contracts.detailInTx(tx, p, contract.id),
          };
        },
      ),
    );
    return done.response;
  }
}
