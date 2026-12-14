import {
  type ContractDto,
  type CountersignBody,
  type SignatureRequestDto,
  type SignerCandidatesDto,
  type SignedLinkDto,
  CreateSignatureRequestBodySchema,
  CountersignBodySchema,
  RecordSignedCopyBodySchema,
  VoidSignatureRequestBodySchema,
} from '@bos/contracts';
import {
  contractSignatureRequests,
  contractSigners,
  contractVersions,
  contracts,
  customers,
  documentTemplates,
  documents,
  documentVersions,
  idpOrgs,
  users,
} from '@bos/db';
import { ForbiddenException, Inject, Injectable, Optional } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import { RoleCache } from '../../../platform/authz/role-cache';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { readSetting } from '../../../platform/settings/settings.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { parseOr400 } from '../../approvals/approvals.controller';
import { ContractsCaller } from '../contracts.service';
import { ContractsService } from '../contracts.service';
import {
  badExpiry,
  badSignedCopy,
  contractDbError,
  notClean,
  notYourTurn,
  requestClosed,
  requestNotFound,
  requestOpen,
  signerNotNamed,
  signerNotPortalUser,
  signingSwitchedOff,
  versionNotApproved,
  wordingUnconfirmed,
} from './esign.errors';
import { InAppESign } from './in-app-esign';
import { CONTRACT_SIGNED_HOOK, type ContractSignedHook } from './esign.adapter';
import { assertSignatoriesValid } from '../../../platform/settings/contract-signing-switch';
import { loadAssignmentParties, partyHolds } from '../../leads/lead-assignee';
import { CONTRACT_VERSION_OWNER_TYPE } from '../contract-document.policy';
import { CONTRACTS_CLOCK } from '../contracts.service';
import {
  applySignature,
  lockOpenRequest,
  nextPendingSigner,
  notifyTurn,
  openRequestOfVersion,
  signingContext,
  type SignStepDeps,
} from './sign-step';
import { CONTRACT_SIGNING_MAX_DAYS } from './esign.constants';
import { kathmanduDateString } from '@bos/locale';
import { pdfNotReady, staleVersion } from '../contracts.errors';
import { recordSignedCopy } from './signed-copy-upload';

interface CustomerSigner {
  userId: string;
  name: string;
  email: string;
}

@Injectable()
export class SignatureRequestsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: ContractsCaller,
    private readonly contracts: ContractsService,
    private readonly esign: InAppESign,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly documents: DocumentsService,
    private readonly roleCache: RoleCache,
    @Optional()
    @Inject(CONTRACT_SIGNED_HOOK)
    private readonly signedHook: ContractSignedHook | null = null,
    @Optional() @Inject(CONTRACTS_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  async send(
    contractId: string,
    versionId: string,
    raw: unknown,
    key: string,
  ): Promise<SignatureRequestDto> {
    const body = parseOr400(CreateSignatureRequestBodySchema, raw);
    return this.write(
      'contract_signature.send',
      key,
      { contractId, versionId, ...body },
      201,
      async (tx, scope, actor, p) => {
        const { contract, version } = await this.contracts.loadForWrite(
          tx,
          p,
          contractId,
          versionId,
          'contract.send',
        );
        if ((await readSetting(tx, scope, 'outbound.contract_signing')).value !== true)
          throw signingSwitchedOff();
        if (version === null || version.status !== 'approved') throw versionNotApproved();
        if (version.renderState !== 'rendered' || version.renderedSha256 === null)
          throw pdfNotReady();

        if (version.templateId === null) throw wordingUnconfirmed();
        const [template] = await tx
          .select({ wordingConfirmedAt: documentTemplates.wordingConfirmedAt })
          .from(documentTemplates)
          .where(
            and(
              eq(documentTemplates.tenantId, scope.tenantId),
              eq(documentTemplates.organizationId, scope.organizationId),
              eq(documentTemplates.id, version.templateId),
            ),
          )
          .limit(1);
        if (template?.wordingConfirmedAt === null || template === undefined)
          throw wordingUnconfirmed();
        if (await openRequestOfVersion(tx, scope, versionId, true)) throw requestOpen();

        const companyIds = body.signers
          .filter((signer) => signer.party === 'company')
          .map((s) => s.userId);
        const signatories = (await readSetting(tx, scope, 'contracts.signatories')).value;
        if (companyIds.some((id) => !signatories.includes(id))) throw signerNotNamed();
        await assertSignatoriesValid(tx, scope, companyIds, this.roleCache);

        const customerPeople = await this.customerAdmins(tx, scope, contract.customerPartyId ?? '');
        const companyUsers = companyIds.length
          ? await tx
              .select({ id: users.id, displayName: users.displayName, email: users.email })
              .from(users)
              .where(and(eq(users.tenantId, scope.tenantId), inArray(users.id, companyIds)))
          : [];
        const signers = body.signers.map((signer) => {
          if (signer.party === 'customer') {
            const candidate = customerPeople.find((person) => person.userId === signer.userId);
            if (candidate === undefined) throw signerNotPortalUser();
            return { ...signer, name: candidate.name, email: candidate.email };
          }
          const candidate = companyUsers.find((user) => user.id === signer.userId);
          if (candidate?.email == null) throw signerNotNamed();
          return {
            ...signer,
            name: candidate.displayName ?? candidate.email,
            email: candidate.email,
          };
        });

        const now = this.clock();
        const today = kathmanduDateString(now);
        const defaultDays = (await readSetting(tx, scope, 'contracts.signing_expiry_days')).value;
        const expiresOn = body.expiresOn ?? addDays(today, defaultDays);
        if (expiresOn <= today || expiresOn > addDays(today, CONTRACT_SIGNING_MAX_DAYS))
          throw badExpiry();
        const expiresAt = new Date(`${expiresOn}T23:59:59+05:45`);

        let created: { requestId: string };
        try {
          created = await this.esign.createRequest(tx, scope, actor, {
            contractVersionId: versionId,
            documentSha256: version.renderedSha256,
            expiresAt,
            signers,
          });
        } catch (error) {
          const mapped = contractDbError(error);
          if (mapped) throw mapped;
          throw error;
        }
        await updateVersioned(tx, contractVersions, versionId, body.expectedVersion, {
          status: 'out_for_signature',
          updatedAt: now,
        });
        await this.audit.record(tx, {
          action: 'contract_signature.requested',
          entityType: 'contract_signature_requests',
          entityId: created.requestId,
          meta: { contractId, versionId, signers: signers.length, expiresOn },
        });
        const context = await signingContext(tx, scope, created.requestId);
        const first = await nextPendingSigner(tx, scope, created.requestId);
        const [request] = await tx
          .select()
          .from(contractSignatureRequests)
          .where(
            and(
              eq(contractSignatureRequests.tenantId, scope.tenantId),
              eq(contractSignatureRequests.organizationId, scope.organizationId),
              eq(contractSignatureRequests.id, created.requestId),
            ),
          )
          .limit(1);
        if (request === undefined) throw requestNotFound();
        await notifyTurn(tx, scope, this.deps, {
          request,
          signer: first,
          ctx: context,
          reminder: false,
          dedupeSuffix: '',
        });
        return this.callerStatus(tx, scope, created.requestId, p.userId);
      },
    );
  }

  async voidRequest(requestId: string, raw: unknown, key: string): Promise<SignatureRequestDto> {
    const body = parseOr400(VoidSignatureRequestBodySchema, raw);
    return this.write(
      'contract_signature.void',
      key,
      { requestId, ...body },
      200,
      async (tx, scope, actor, p) => {
        const request = await lockOpenRequest(tx, scope, requestId);
        const target = await this.contractOfRequest(tx, scope, requestId);
        await this.contracts.loadForWrite(
          tx,
          p,
          target.contractId,
          request.contractVersionId,
          'contract.send',
        );
        if (request.version !== body.expectedVersion) throw staleVersion();
        await this.esign.void(tx, scope, actor, requestId, body.reason);
        return this.callerStatus(tx, scope, requestId, p.userId);
      },
    );
  }

  async remind(requestId: string, key: string): Promise<void> {
    await this.write(
      'contract_signature.remind',
      key,
      { requestId },
      204,
      async (tx, scope, actor, p) => {
        const request = await lockOpenRequest(tx, scope, requestId);
        const target = await this.contractOfRequest(tx, scope, requestId);
        await this.contracts.loadForWrite(
          tx,
          p,
          target.contractId,
          request.contractVersionId,
          'contract.send',
        );
        if ((await readSetting(tx, scope, 'outbound.contract_signing')).value !== true)
          throw signingSwitchedOff();
        const next = await nextPendingSigner(tx, scope, requestId);
        const now = this.clock();
        const context = await signingContext(tx, scope, requestId);
        await notifyTurn(tx, scope, this.deps, {
          request,
          signer: next,
          ctx: context,
          reminder: true,
          dedupeSuffix: `:${Math.floor(now.getTime() / 1000)}`,
        });
        await tx
          .update(contractSignatureRequests)
          .set({
            remindedAt: now,
            updatedAt: now,
            version: sql`${contractSignatureRequests.version} + 1`,
          })
          .where(
            and(
              eq(contractSignatureRequests.tenantId, scope.tenantId),
              eq(contractSignatureRequests.organizationId, scope.organizationId),
              eq(contractSignatureRequests.id, requestId),
            ),
          );
        await this.esign.recordEvent(tx, scope, {
          requestId,
          signerId: next?.id ?? null,
          kind: 'reminded',
          actor,
          at: now,
        });
        await this.audit.record(tx, {
          action: 'contract_signature.reminded',
          entityType: 'contract_signature_requests',
          entityId: requestId,
          meta: { signerId: next?.id ?? null },
        });
        return null;
      },
    );
  }

  async countersign(
    requestId: string,
    raw: unknown,
    key: string,
    authTime: Date | null,
  ): Promise<SignatureRequestDto> {
    const body = parseOr400(CountersignBodySchema, raw);
    return this.write(
      'contract_signature.countersign',
      key,
      { requestId, ...body },
      200,
      async (tx, scope, actor, p) => {
        const request = await lockOpenRequest(tx, scope, requestId);
        const target = await this.contractOfRequest(tx, scope, requestId);
        await this.contracts.loadForWrite(
          tx,
          p,
          target.contractId,
          request.contractVersionId,
          'contract.sign',
        );
        const [signer] = await tx
          .select()
          .from(contractSigners)
          .where(
            and(
              eq(contractSigners.tenantId, scope.tenantId),
              eq(contractSigners.organizationId, scope.organizationId),
              eq(contractSigners.requestId, requestId),
              eq(contractSigners.userId, p.userId),
              eq(contractSigners.party, 'company'),
            ),
          )
          .limit(1)
          .for('update');
        if (!signer) throw notYourTurn();
        if (signer.status !== 'pending') throw requestClosed();
        const next = await nextPendingSigner(tx, scope, requestId);
        if (next?.id !== signer.id) throw notYourTurn();
        const context = await signingContext(tx, scope, requestId);
        await applySignature(tx, scope, actor, this.deps, {
          request,
          signer,
          body,
          authTime,
          now: this.clock(),
          ctx: context,
        });
        return this.callerStatus(tx, scope, requestId, p.userId);
      },
    );
  }

  async recordSignedCopy(
    contractId: string,
    versionId: string,
    raw: unknown,
    key: string,
  ): Promise<ContractDto> {
    const body = parseOr400(RecordSignedCopyBodySchema, raw);
    return this.write(
      'contract_version.record_signed_copy',
      key,
      { contractId, versionId, ...body },
      200,
      async (tx, scope, actor, p) => {
        return recordSignedCopy(
          tx,
          scope,
          actor,
          p,
          { contracts: this.contracts, audit: this.audit, signedHook: this.signedHook },
          contractId,
          versionId,
          body,
          this.clock(),
        );
      },
    );
  }

  async signedCopyLink(contractId: string, versionId: string): Promise<SignedLinkDto> {
    const { scope, actor, principal: p } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        await this.contracts.detailInTx(tx, p, contractId);
        const [version] = await tx
          .select()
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
        if (!version) throw requestNotFound();
        if (!version.signedCopyDocumentId) throw pdfNotReady();
        const [file] = await tx
          .select({ status: documentVersions.status })
          .from(documents)
          .innerJoin(documentVersions, eq(documentVersions.id, documents.currentVersionId))
          .where(
            and(
              eq(documents.tenantId, scope.tenantId),
              eq(documents.organizationId, scope.organizationId),
              eq(documents.id, version.signedCopyDocumentId),
              eq(documents.ownerType, CONTRACT_VERSION_OWNER_TYPE),
              eq(documents.ownerId, versionId),
              isNull(documents.removedAt),
              eq(documentVersions.tenantId, scope.tenantId),
              eq(documentVersions.organizationId, scope.organizationId),
            ),
          )
          .limit(1);
        if (file?.status !== 'clean') throw pdfNotReady();
        return this.documents.issueLinkForOwner(
          scope,
          { ownerType: CONTRACT_VERSION_OWNER_TYPE, ownerId: versionId },
          version.signedCopyDocumentId,
        );
      },
      READ_ONLY,
    );
  }

  async signerCandidates(contractId: string): Promise<SignerCandidatesDto> {
    const { scope, actor, principal: p } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        await this.contracts.detailInTx(tx, p, contractId);
        const [contract] = await tx
          .select()
          .from(contracts)
          .where(
            and(
              eq(contracts.tenantId, scope.tenantId),
              eq(contracts.organizationId, scope.organizationId),
              eq(contracts.id, contractId),
            ),
          )
          .limit(1);
        if (!contract) throw requestNotFound();
        const ref = {
          tenantId: contract.tenantId,
          organizationId: contract.organizationId,
          ownerUserId: contract.ownerUserId,
          departmentId: contract.departmentId,
          customerPartyId: contract.customerPartyId,
          sodUserIds: [],
        };
        const access = can(p, 'contract.send', ref);
        if (!access.allowed)
          throw new ForbiddenException({
            code: 'forbidden',
            message: 'Forbidden',
            reason: access.reason,
          });
        const customer = await this.customerAdmins(tx, scope, contract.customerPartyId ?? '');
        const ids = (await readSetting(tx, scope, 'contracts.signatories')).value;
        const company: SignerCandidatesDto['company'] = [];
        for (const person of await loadAssignmentParties(tx, scope, ids)) {
          if (!(await partyHolds(this.roleCache, scope, person, 'contract.sign'))) continue;
          if (!person.email) continue;
          company.push({
            userId: person.userId,
            name: person.displayName ?? person.email ?? 'Unnamed user',
            email: person.email,
          });
        }
        return { customer, company: company.sort((a, b) => a.name.localeCompare(b.name)) };
      },
      READ_ONLY,
    );
  }

  private get deps(): SignStepDeps {
    return { esign: this.esign, audit: this.audit, notify: this.notify };
  }

  private async write<T>(
    command: string,
    key: string,
    body: unknown,
    status: number,
    fn: (
      tx: DbTransaction,
      scope: TxScope,
      actor: Actor,
      p: ReturnType<ContractsCaller['current']>['principal'],
    ) => Promise<T>,
  ): Promise<T> {
    const { scope, actor, principal: p } = this.caller.current();
    const result = await withTx(this.db, scope, actor, (tx) =>
      withIdempotency(tx, { command, key, body }, async () => ({
        status,
        response: await fn(tx, scope, actor, p),
      })),
    );
    if (!result.replayed) await this.notify.nudge();
    return result.response;
  }

  private async callerStatus(tx: DbTransaction, scope: TxScope, id: string, userId: string) {
    const dto = await this.esign.status(tx, scope, id);
    const rows = await tx
      .select({ id: contractSigners.id, userId: contractSigners.userId })
      .from(contractSigners)
      .where(
        and(
          eq(contractSigners.tenantId, scope.tenantId),
          eq(contractSigners.organizationId, scope.organizationId),
          eq(contractSigners.requestId, id),
        ),
      );
    const callerIds = new Set(rows.filter((row) => row.userId === userId).map((row) => row.id));
    return {
      ...dto,
      signers: dto.signers.map((signer) => ({ ...signer, isCaller: callerIds.has(signer.id) })),
    };
  }

  private async contractOfRequest(tx: DbTransaction, scope: TxScope, requestId: string) {
    const [row] = await tx
      .select({ contractId: contracts.id })
      .from(contractSignatureRequests)
      .innerJoin(
        contractVersions,
        and(
          eq(contractVersions.tenantId, contractSignatureRequests.tenantId),
          eq(contractVersions.organizationId, contractSignatureRequests.organizationId),
          eq(contractVersions.id, contractSignatureRequests.contractVersionId),
        ),
      )
      .innerJoin(
        contracts,
        and(
          eq(contracts.tenantId, contractVersions.tenantId),
          eq(contracts.organizationId, contractVersions.organizationId),
          eq(contracts.id, contractVersions.contractId),
        ),
      )
      .where(
        and(
          eq(contractSignatureRequests.tenantId, scope.tenantId),
          eq(contractSignatureRequests.organizationId, scope.organizationId),
          eq(contractSignatureRequests.id, requestId),
        ),
      )
      .limit(1);
    if (!row) throw requestNotFound();
    return row;
  }

  private async customerAdmins(
    tx: DbTransaction,
    scope: TxScope,
    partyId: string,
  ): Promise<CustomerSigner[]> {
    const rows = await tx
      .select({ userId: users.id, name: users.displayName, email: users.email })
      .from(users)
      .innerJoin(idpOrgs, and(eq(idpOrgs.tenantId, users.tenantId), eq(idpOrgs.id, users.idpOrgId)))
      .where(
        and(
          eq(users.tenantId, scope.tenantId),
          eq(users.status, 'active'),
          eq(idpOrgs.kind, 'customer'),
          eq(idpOrgs.partyId, partyId),
          sql`${users.email} IS NOT NULL`,
          sql`EXISTS (SELECT 1 FROM app.user_roles ur WHERE ur.tenant_id = ${scope.tenantId}::uuid AND ur.user_id = ${users.id} AND ur.role_key = 'customer_admin')`,
        ),
      )
      .orderBy(asc(users.displayName), asc(users.email));
    return rows.flatMap((row) =>
      row.email === null
        ? []
        : [{ userId: row.userId, name: row.name ?? row.email, email: row.email }],
    );
  }
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
