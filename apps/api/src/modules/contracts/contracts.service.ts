// ContractsService (C14): the contract reads (list, detail), terminate, and the plain read other units use to link a
// contract (getForLink). Every read is in the caller's entity under scopeWhereFor('contract.read'), so another
// entity's contract, or another owner's under `own` scope, is a 404 rather than a 403 that would confirm it exists.
// Writes lock the contract row, then the version row, each with its own single-table select (a locked joined select
// makes drizzle write `FOR UPDATE OF "app"."t"`, which Postgres refuses).
import {
  type ContractCapabilities,
  type ContractClause,
  type ContractDto,
  type ContractListItem,
  type ContractStatus,
  type ContractType,
  type ContractVersionDto,
  type ListContractsQuery,
  type Permission,
  type TerminateContractBody,
} from '@bos/contracts';
import {
  contracts,
  contractVersions,
  contractSignatureRequests,
  contractSigners,
  customerContacts,
  customers,
  projects,
  quotations,
  salesOrders,
  users,
} from '@bos/db';
import { ForbiddenException, Inject, Injectable, Optional } from '@nestjs/common';
import { and, count, desc, eq, ilike, or, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';

import { AuditService } from '../../platform/audit/audit.service';
import { scopeWhereFor } from '../../platform/authz/authz.service';
import { can } from '../../platform/authz/can';
import { principal, type Principal } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../platform/db/idempotency';
import { READ_ONLY, requestTx, withTx, type Actor, type TxScope } from '../../platform/db/tx';
import { escapeLike } from '../../platform/list/search-page';
import { contractNotFound, notActive } from './contracts.errors';
import { InAppESign } from './esign/in-app-esign';
import { nextPendingSigner } from './esign/sign-step';

/** The numbering series of contracts: CON-2083/84-00001. */
export const CONTRACT_SERIES = 'CON';

export const CONTRACTS_CLOCK = Symbol('CONTRACTS_CLOCK');

export type ContractRow = typeof contracts.$inferSelect;
export type ContractVersionRow = typeof contractVersions.$inferSelect;

/** What another unit needs to link a contract to its own record. */
export interface ContractLinkView {
  id: string;
  number: string;
  status: ContractStatus;
  contractType: ContractType;
  customerPartyId: string;
  salesOrderId: string | null;
  projectId: string | null;
  signedCopyDocumentId: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
}

export interface ContractsCallerInfo {
  scope: TxScope;
  actor: Actor;
  principal: Principal;
}

/** Who is calling the contract routes, read from the request store (a class so tests can switch the caller). */
@Injectable()
export class ContractsCaller {
  current(): ContractsCallerInfo {
    const { scope, actor } = requestTx();
    return { scope, actor, principal: principal() };
  }
}

/** Version statuses a revise starts from (section 15 choice 3 adds `rejected`). */
export const REVISABLE_VERSION_STATUSES: ReadonlySet<string> = new Set([
  'approved',
  'declined',
  'expired',
  'signed',
  'rejected',
]);
/** Version statuses whose content may still change. */
export const EDITABLE_VERSION_STATUSES: ReadonlySet<string> = new Set(['draft', 'returned']);

const AUDIT_ENTITY = 'contracts';
const iso = (d: Date | null) => (d === null ? null : d.toISOString());
const hex = (b: Buffer | null) => (b === null ? null : b.toString('hex'));
const nameOf = (u: { displayName: string | null; email: string | null } | undefined) =>
  u?.displayName ?? u?.email ?? 'Unnamed user';

/** Portal callers never reach contracts (copy of the quotation document service's guard). */
export function assertStaff(p: Principal): void {
  if (p.orgKind !== 'staff') {
    throw new ForbiddenException({
      code: 'forbidden',
      message: 'Forbidden',
      reason: 'no_permission',
    });
  }
}

@Injectable()
export class ContractsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: ContractsCaller,
    private readonly audit: AuditService,
    private readonly esign: InAppESign,
    @Optional()
    @Inject(CONTRACTS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** One page of the contracts the caller may read, newest first, and the count of all matches. */
  async list(query: ListContractsQuery): Promise<{ rows: ContractListItem[]; total: number }> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    const conditions: SQL[] = [];
    if (query.type !== undefined) conditions.push(eq(contracts.contractType, query.type));
    if (query.status !== undefined) conditions.push(eq(contracts.status, query.status));
    if (query.customer !== undefined)
      conditions.push(eq(contracts.customerPartyId, query.customer));
    if (query.owner !== undefined) conditions.push(eq(contracts.ownerUserId, query.owner));
    if (query.q !== undefined && query.q !== '') {
      const pattern = `%${escapeLike(query.q)}%`;
      conditions.push(or(ilike(contracts.number, pattern), ilike(contracts.title, pattern))!);
    }
    if (query.view === 'awaiting_signature') {
      conditions.push(eq(contractVersions.status, 'out_for_signature'));
    }
    const currentVersion = and(
      eq(contractVersions.tenantId, contracts.tenantId),
      eq(contractVersions.id, contracts.currentVersionId),
    );
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select({
            id: contracts.id,
            number: contracts.number,
            title: contracts.title,
            contractType: contracts.contractType,
            status: contracts.status,
            versionStatus: contractVersions.status,
            customerId: customers.id,
            customerName: customers.legalName,
            currency: contractVersions.currency,
            amount: contractVersions.amount,
            signedAt: contractVersions.signedAt,
            effectiveTo: contracts.effectiveTo,
            ownerDisplayName: users.displayName,
            ownerEmail: users.email,
          })
          .from(contracts)
          .innerJoin(contractVersions, currentVersion)
          .innerJoin(
            customers,
            and(
              eq(customers.tenantId, contracts.tenantId),
              eq(customers.id, contracts.customerPartyId),
            ),
          )
          .leftJoin(
            users,
            and(eq(users.tenantId, contracts.tenantId), eq(users.id, contracts.ownerUserId)),
          )
          .where(and(scopeWhereFor(p, contracts, 'contract.read'), ...conditions))
          .orderBy(desc(contracts.createdAt), desc(contracts.id))
          .limit(query.limit)
          .offset(query.offset);
        const [counted] = await tx
          .select({ total: count() })
          .from(contracts)
          .innerJoin(contractVersions, currentVersion)
          .where(and(scopeWhereFor(p, contracts, 'contract.read'), ...conditions));
        return {
          rows: rows.map((r) => ({
            id: r.id,
            number: r.number,
            title: r.title,
            contractType: r.contractType,
            status: r.status,
            versionStatus: r.versionStatus,
            customer: { id: r.customerId, name: r.customerName },
            currency: r.currency,
            amount: r.amount,
            signedAt: iso(r.signedAt),
            effectiveTo: r.effectiveTo,
            ownerName: nameOf({
              displayName: r.ownerDisplayName,
              email: r.ownerEmail,
            }),
          })),
          total: counted?.total ?? 0,
        };
      },
      READ_ONLY,
    );
  }

  async detail(contractId: string): Promise<ContractDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    return withTx(this.db, scope, actor, (tx) => this.detailInTx(tx, p, contractId), READ_ONLY);
  }

  /** The contract with all its versions, as the caller may see it; 404 outside the caller's read scope. */
  async detailInTx(tx: DbTransaction, p: Principal, contractId: string): Promise<ContractDto> {
    const [c] = await tx
      .select()
      .from(contracts)
      .where(and(scopeWhereFor(p, contracts, 'contract.read'), eq(contracts.id, contractId)))
      .limit(1);
    if (c === undefined) throw contractNotFound();
    const versions = await tx
      .select()
      .from(contractVersions)
      .where(
        and(
          eq(contractVersions.tenantId, c.tenantId),
          eq(contractVersions.organizationId, c.organizationId),
          eq(contractVersions.contractId, c.id),
        ),
      )
      .orderBy(desc(contractVersions.versionNo));
    const current = versions.find((v) => v.id === c.currentVersionId);
    if (current === undefined) throw contractNotFound();
    const tenant = (col: PgColumn) => eq(col, c.tenantId);

    const [customer] = await tx
      .select({ id: customers.id, name: customers.legalName })
      .from(customers)
      .where(and(tenant(customers.tenantId), eq(customers.id, c.customerPartyId ?? '')))
      .limit(1);
    const contact =
      c.contactId === null
        ? undefined
        : (
            await tx
              .select({
                id: customerContacts.id,
                name: customerContacts.fullName,
              })
              .from(customerContacts)
              .where(and(tenant(customerContacts.tenantId), eq(customerContacts.id, c.contactId)))
              .limit(1)
          )[0];
    const quotation =
      c.quotationId === null
        ? undefined
        : (
            await tx
              .select({ id: quotations.id, number: quotations.number })
              .from(quotations)
              .where(and(tenant(quotations.tenantId), eq(quotations.id, c.quotationId)))
              .limit(1)
          )[0];
    const salesOrder =
      c.salesOrderId === null
        ? undefined
        : (
            await tx
              .select({ id: salesOrders.id, number: salesOrders.number })
              .from(salesOrders)
              .where(and(tenant(salesOrders.tenantId), eq(salesOrders.id, c.salesOrderId)))
              .limit(1)
          )[0];
    const project =
      c.projectId === null
        ? undefined
        : (
            await tx
              .select({ id: projects.id, name: projects.name })
              .from(projects)
              .where(and(tenant(projects.tenantId), eq(projects.id, c.projectId)))
              .limit(1)
          )[0];
    const people = await tx
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
      })
      .from(users)
      .where(
        and(
          tenant(users.tenantId),
          or(eq(users.id, c.ownerUserId), eq(users.id, current.createdBy)),
        ),
      );
    const person = (id: string) => people.find((u) => u.id === id);

    const ref = {
      tenantId: c.tenantId,
      organizationId: c.organizationId,
      ownerUserId: c.ownerUserId,
      departmentId: c.departmentId,
      customerPartyId: c.customerPartyId,
      sodUserIds: [] as string[],
    };
    const allowed = (key: Permission) => can(p, key, ref).allowed;
    const editable = EDITABLE_VERSION_STATUSES.has(current.status);
    const signingScope = { tenantId: c.tenantId, organizationId: c.organizationId };
    const [request] = await tx
      .select()
      .from(contractSignatureRequests)
      .where(
        and(
          eq(contractSignatureRequests.tenantId, c.tenantId),
          eq(contractSignatureRequests.organizationId, c.organizationId),
          eq(contractSignatureRequests.contractVersionId, current.id),
        ),
      )
      .orderBy(desc(contractSignatureRequests.sentAt), desc(contractSignatureRequests.id))
      .limit(1);
    const signatureRequest =
      request === undefined
        ? null
        : await this.esign.status(tx, signingScope, request.id).then(async (dto) => {
            const signerRows = await tx
              .select({ id: contractSigners.id, userId: contractSigners.userId })
              .from(contractSigners)
              .where(
                and(
                  eq(contractSigners.tenantId, c.tenantId),
                  eq(contractSigners.organizationId, c.organizationId),
                  eq(contractSigners.requestId, request.id),
                ),
              );
            const callerSignerIds = new Set(
              signerRows.filter((signer) => signer.userId === p.userId).map((signer) => signer.id),
            );
            return {
              ...dto,
              signers: dto.signers.map((signer) => ({
                ...signer,
                isCaller: callerSignerIds.has(signer.id),
              })),
            };
          });
    const open = request?.status === 'sent' || request?.status === 'partially_signed';
    const next = open ? await nextPendingSigner(tx, signingScope, request.id) : undefined;
    const capabilities: ContractCapabilities = {
      edit: editable && allowed('contract.draft'),
      submit: editable && allowed('contract.submit'),
      discard: editable && current.versionNo === 1 && allowed('contract.draft'),
      revise:
        REVISABLE_VERSION_STATUSES.has(current.status) &&
        c.status !== 'terminated' &&
        c.status !== 'cancelled' &&
        allowed('contract.draft'),
      send: current.status === 'approved' && !open && allowed('contract.send'),
      countersign:
        open && next?.party === 'company' && next.userId === p.userId && allowed('contract.sign'),
      voidRequest: open && allowed('contract.send'),
      remind: open && allowed('contract.send'),
      recordSignedCopy: current.status === 'approved' && allowed('contract.sign'),
      terminate: c.status === 'active' && allowed('contract.terminate'),
    };

    return {
      id: c.id,
      number: c.number,
      title: c.title,
      contractType: c.contractType,
      status: c.status,
      customer: {
        id: customer?.id ?? c.customerPartyId ?? '',
        name: customer?.name ?? '',
      },
      contact: contact === undefined ? null : { id: contact.id, name: contact.name },
      quotation: quotation === undefined ? null : { id: quotation.id, number: quotation.number },
      salesOrder:
        salesOrder === undefined ? null : { id: salesOrder.id, number: salesOrder.number },
      project: project === undefined ? null : { id: project.id, name: project.name },
      effectiveFrom: c.effectiveFrom,
      effectiveTo: c.effectiveTo,
      terminatedAt: iso(c.terminatedAt),
      terminateReason: c.terminateReason,
      ownerName: nameOf(person(c.ownerUserId)),
      currentVersion: versionDto(current, nameOf(person(current.createdBy))),
      versions: versions.map((v) => ({
        id: v.id,
        versionNo: v.versionNo,
        status: v.status,
        createdAt: v.createdAt.toISOString(),
      })),
      signatureRequest,
      can: capabilities,
      version: c.version,
    };
  }

  /**
   * The contract (and the version, when asked) for a write, both locked FOR UPDATE, read through
   * scopeWhereFor(action); 404 when the contract is out of reach or the version is not one of its versions.
   */
  async loadForWrite(
    tx: DbTransaction,
    p: Principal,
    contractId: string,
    versionId: string | null,
    action: Permission,
  ): Promise<{ contract: ContractRow; version: ContractVersionRow | null }> {
    const [contract] = await tx
      .select()
      .from(contracts)
      .where(and(scopeWhereFor(p, contracts, action), eq(contracts.id, contractId)))
      .limit(1)
      .for('update');
    if (contract === undefined) throw contractNotFound();
    if (versionId === null) return { contract, version: null };
    const [version] = await tx
      .select()
      .from(contractVersions)
      .where(
        and(
          eq(contractVersions.tenantId, contract.tenantId),
          eq(contractVersions.organizationId, contract.organizationId),
          eq(contractVersions.contractId, contract.id),
          eq(contractVersions.id, versionId),
        ),
      )
      .limit(1)
      .for('update');
    if (version === undefined) throw contractNotFound();
    return { contract, version };
  }

  /**
   * 404 unless the contract (and the version, when named) is in reach for `action`, as the write itself would read
   * it. No lock: the controller asks this before answering a bad body with 400, so a contract out of reach is a 404
   * whatever was sent.
   */
  async assertInReach(
    contractId: string,
    versionId: string | null,
    action: Permission,
  ): Promise<void> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [contract] = await tx
          .select({ id: contracts.id })
          .from(contracts)
          .where(and(scopeWhereFor(p, contracts, action), eq(contracts.id, contractId)))
          .limit(1);
        if (contract === undefined) throw contractNotFound();
        if (versionId === null) return;
        const [version] = await tx
          .select({ id: contractVersions.id })
          .from(contractVersions)
          .where(
            and(
              eq(contractVersions.tenantId, scope.tenantId),
              eq(contractVersions.organizationId, scope.organizationId),
              eq(contractVersions.contractId, contractId),
              eq(contractVersions.id, versionId),
            ),
          )
          .limit(1);
        if (version === undefined) throw contractNotFound();
      },
      READ_ONLY,
    );
  }

  /** Ends an active contract early with a reason. */
  async terminate(
    contractId: string,
    body: TerminateContractBody,
    idempotencyKey: string,
  ): Promise<ContractDto> {
    const { scope, actor, principal: p } = this.caller.current();
    assertStaff(p);
    const done = await withTx(this.db, scope, actor, (tx) =>
      withIdempotency(
        tx,
        {
          command: 'contract.terminate',
          key: idempotencyKey,
          body: { contractId, ...body },
        },
        async () => {
          const now = this.clock();
          const { contract } = await this.loadForWrite(
            tx,
            p,
            contractId,
            null,
            'contract.terminate',
          );
          if (contract.status !== 'active') throw notActive();
          await updateVersioned(tx, contracts, contract.id, body.expectedVersion, {
            status: 'terminated',
            terminatedAt: now,
            terminateReason: body.reason,
            updatedAt: now,
          });
          await this.audit.record(tx, {
            action: 'contract.terminated',
            entityType: AUDIT_ENTITY,
            entityId: contract.id,
            before: { status: contract.status },
            after: { status: 'terminated' },
            meta: { reason: body.reason },
          });
          return {
            status: 200,
            response: await this.detailInTx(tx, p, contract.id),
          };
        },
      ),
    );
    return done.response;
  }

  /** The contract for a link from another unit, or null. No permission check: the caller checked its own. */
  async getForLink(
    tx: DbTransaction,
    scope: TxScope,
    contractId: string,
  ): Promise<ContractLinkView | null> {
    const [row] = await tx
      .select({
        id: contracts.id,
        number: contracts.number,
        status: contracts.status,
        contractType: contracts.contractType,
        customerPartyId: contracts.customerPartyId,
        salesOrderId: contracts.salesOrderId,
        projectId: contracts.projectId,
        signedCopyDocumentId: contractVersions.signedCopyDocumentId,
        effectiveFrom: contracts.effectiveFrom,
        effectiveTo: contracts.effectiveTo,
      })
      .from(contracts)
      .leftJoin(
        contractVersions,
        and(
          eq(contractVersions.tenantId, contracts.tenantId),
          eq(contractVersions.id, contracts.currentVersionId),
        ),
      )
      .where(
        and(
          eq(contracts.tenantId, scope.tenantId),
          eq(contracts.organizationId, scope.organizationId),
          eq(contracts.id, contractId),
        ),
      )
      .limit(1);
    if (row === undefined) return null;
    return { ...row, customerPartyId: row.customerPartyId ?? '' };
  }
}

/** The version as the API shows it. */
export function versionDto(v: ContractVersionRow, createdByName: string): ContractVersionDto {
  const snapshot = v.templateSnapshot as { name?: unknown };
  return {
    id: v.id,
    versionNo: v.versionNo,
    status: v.status,
    quotationVersionId: v.quotationVersionId,
    templateId: v.templateId,
    templateName: typeof snapshot.name === 'string' ? snapshot.name : '',
    clauses: v.clauses as ContractClause[],
    clausesEdited: v.clausesEdited,
    changeReason: v.changeReason,
    currency: v.currency,
    amount: v.amount,
    amountNpr: v.amountNpr,
    renderState: v.renderState,
    renderedSha256: hex(v.renderedSha256),
    approvalRequestId: v.approvalRequestId,
    submittedAt: iso(v.submittedAt),
    approvedAt: iso(v.approvedAt),
    signedAt: iso(v.signedAt),
    signedVia: v.signedVia,
    signedCopyDocumentId: v.signedCopyDocumentId,
    createdByName,
    version: v.version,
  };
}
