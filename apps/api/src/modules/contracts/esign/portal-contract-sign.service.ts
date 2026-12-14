import type {
  CountersignBody,
  DocumentVersionDto,
  PortalContractDto,
  SignatureImageUpload,
  SigningCodeSent,
} from '@bos/contracts';
import {
  DeclineContractBodySchema,
  RequestSigningCodeBodySchema,
  SignatureImageFileSchema,
  SignContractBodySchema,
} from '@bos/contracts';
import {
  contractSignatureRequests,
  contractSigners,
  contractVersions,
  contracts,
  documents,
  documentVersions,
  users,
} from '@bos/db';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { Readable } from 'node:stream';

import { AuditService } from '../../../platform/audit/audit.service';
import { FieldCipher } from '../../../platform/crypto/field-cipher';
import { DB, type Db } from '../../../platform/db/db.module';
import { updateVersioned } from '../../../platform/db/idempotency';
import { CoreConfig } from '../../../platform/config/config';
import { requestTx, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { readBranding } from '../../../platform/settings/company-branding';
import { readSetting } from '../../../platform/settings/settings.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { type EmailProvider, redactError } from '../../../platform/notify/email.provider';
import { renderEmail } from '../../../platform/notify/templates';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { assertCustomerCaller, PortalCaller } from '../../portal/portal.caller';
import { parseOr400 } from '../../approvals/approvals.controller';
import { CONTRACTS_CLOCK } from '../contracts.service';
import { PortalContractsService } from '../links/portal-contracts.service';
import { InAppESign } from './in-app-esign';
import {
  CONTRACT_SIGNING_CODE_MAX_ATTEMPTS,
  CONTRACT_SIGNING_CODE_RESEND_SECONDS,
  CONTRACT_SIGNING_CODE_TTL_MINUTES,
} from './esign.constants';
import {
  codeExpired,
  codeInvalid,
  codeLocked,
  codeNotSent,
  codeRequired,
  codeTooSoon,
  notYourTurn,
  requestClosed,
  requestNotFound,
  signingSwitchedOff,
} from './esign.errors';
import { CONTRACT_SIGNER_OWNER_TYPE } from './signer-owner.policy';
import {
  applySignature,
  nextPendingSigner,
  openRequestOfVersion,
  signingContext,
} from './sign-step';
import {
  generateSigningCode,
  hashSigningCode,
  maskEmail,
  SIGNING_CODE_GENERATOR,
  SIGNING_CODE_MAILER,
  verifySigningCode,
} from './signing-code';

interface CallerSigner {
  contract: typeof contracts.$inferSelect;
  request: typeof contractSignatureRequests.$inferSelect;
  signer: typeof contractSigners.$inferSelect;
}

@Injectable()
export class PortalContractSignService {
  private readonly logger = new Logger(PortalContractSignService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PortalCaller,
    private readonly esign: InAppESign,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly documents: DocumentsService,
    private readonly cipher: FieldCipher,
    private readonly config: CoreConfig,
    private readonly portalContracts: PortalContractsService,
    @Inject(SIGNING_CODE_MAILER) private readonly mailer: EmailProvider,
    @Optional()
    @Inject(SIGNING_CODE_GENERATOR)
    private readonly newCode: () => string = generateSigningCode,
    @Optional() @Inject(CONTRACTS_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  async requestCode(contractId: string, raw: unknown): Promise<SigningCodeSent> {
    parseOr400(RequestSigningCodeBodySchema, raw ?? {});
    const { p, scope, actor } = this.portalCaller();
    const now = this.clock();
    return withTx(this.db, scope, actor, async (tx) => {
      const { contract, request, signer } = await this.callerSigner(
        tx,
        scope,
        p,
        contractId,
        'turn',
      );
      if ((await readSetting(tx, scope, 'outbound.contract_signing')).value !== true)
        throw signingSwitchedOff();
      if (
        signer.codeSentAt !== null &&
        now.getTime() - signer.codeSentAt.getTime() < CONTRACT_SIGNING_CODE_RESEND_SECONDS * 1000
      )
        throw codeTooSoon();
      const code = this.newCode();
      const expiresAt = new Date(now.getTime() + CONTRACT_SIGNING_CODE_TTL_MINUTES * 60_000);
      await updateVersioned(tx, contractSigners, signer.id, signer.version, {
        codeHash: hashSigningCode(this.cipher, signer.id, code),
        codeSentAt: now,
        codeExpiresAt: expiresAt,
        codeAttempts: 0,
        updatedAt: now,
      });
      await this.esign.recordEvent(tx, scope, {
        requestId: request.id,
        signerId: signer.id,
        kind: 'code_sent',
        actor,
        at: now,
      });
      await this.audit.record(tx, {
        action: 'contract_signature.code_sent',
        entityType: 'contract_signature_requests',
        entityId: request.id,
        meta: { signerId: signer.id },
      });
      const branding = await readBranding(tx, scope);
      const email = renderEmail(
        'contract.signing_code',
        {
          contractNumber: contract.number,
          code,
          validMinutes: String(CONTRACT_SIGNING_CODE_TTL_MINUTES),
          linkPath: `/contracts/${contract.id}/sign`,
        },
        {
          workspaceUrl: this.config.WORKSPACE_PUBLIC_URL,
          portalUrl: this.config.PORTAL_PUBLIC_URL,
          logo: branding.logo === null ? null : { tenantId: branding.logo.tenantId },
          companyName: branding.displayName,
        },
      );
      try {
        await this.mailer.send({
          to: signer.email,
          subject: email.subject,
          text: email.text,
          html: email.html,
        });
      } catch (error) {
        this.logger.warn(
          `signing code send failed: signer=${signer.id} error=${redactError(error)}`,
        );
        throw codeNotSent();
      }
      return { sentTo: maskEmail(signer.email), expiresAt: expiresAt.toISOString() };
    });
  }

  async sign(contractId: string, raw: unknown): Promise<PortalContractDto> {
    const body = parseOr400(SignContractBodySchema, raw);
    const { p, scope, actor } = this.portalCaller();
    const now = this.clock();
    const result = await withTx(this.db, scope, actor, async (tx) => {
      const { contract, request, signer } = await this.callerSigner(
        tx,
        scope,
        p,
        contractId,
        'turn',
      );
      if (signer.codeHash === null) throw codeRequired();
      if (signer.codeAttempts >= CONTRACT_SIGNING_CODE_MAX_ATTEMPTS) throw codeLocked();
      if (signer.codeExpiresAt === null || signer.codeExpiresAt <= now) throw codeExpired();
      if (!verifySigningCode(this.cipher, signer.id, body.code, signer.codeHash)) {
        const attempts = signer.codeAttempts + 1;
        await updateVersioned(tx, contractSigners, signer.id, signer.version, {
          codeAttempts: attempts,
          updatedAt: now,
        });
        return { kind: 'wrong' as const, locked: attempts >= CONTRACT_SIGNING_CODE_MAX_ATTEMPTS };
      }
      const signature: CountersignBody = {
        method: body.method,
        consent: body.consent,
        consentTextVersion: body.consentTextVersion,
        documentSha256: body.documentSha256,
        ...(body.typedName === undefined ? {} : { typedName: body.typedName }),
        ...(body.signatureDocumentId === undefined
          ? {}
          : { signatureDocumentId: body.signatureDocumentId }),
      };
      const context = await signingContext(tx, scope, request.id);
      await applySignature(
        tx,
        scope,
        actor,
        { esign: this.esign, audit: this.audit, notify: this.notify },
        {
          request,
          signer,
          body: signature,
          authTime: null,
          now,
          ctx: context,
        },
      );
      return { kind: 'signed' as const, contractId: contract.id };
    });
    if (result.kind === 'wrong') throw result.locked ? codeLocked() : codeInvalid();
    await this.notify.nudge();
    return this.portalContracts.get(result.contractId);
  }

  async decline(contractId: string, raw: unknown): Promise<PortalContractDto> {
    const body = parseOr400(DeclineContractBodySchema, raw);
    const { p, scope, actor } = this.portalCaller();
    const now = this.clock();
    const completed = await withTx(this.db, scope, actor, async (tx) => {
      const { contract, request, signer } = await this.callerSigner(
        tx,
        scope,
        p,
        contractId,
        'pending',
      );
      await updateVersioned(tx, contractSigners, signer.id, signer.version, {
        status: 'declined',
        declineReason: body.reason,
        codeHash: null,
        codeExpiresAt: null,
        updatedAt: now,
      });
      await tx
        .update(contractSignatureRequests)
        .set({
          status: 'declined',
          updatedAt: now,
          version: sql`${contractSignatureRequests.version} + 1`,
        })
        .where(
          and(
            eq(contractSignatureRequests.tenantId, scope.tenantId),
            eq(contractSignatureRequests.organizationId, scope.organizationId),
            eq(contractSignatureRequests.id, request.id),
          ),
        );
      await tx
        .update(contractVersions)
        .set({ status: 'declined', updatedAt: now, version: sql`${contractVersions.version} + 1` })
        .where(
          and(
            eq(contractVersions.tenantId, scope.tenantId),
            eq(contractVersions.organizationId, scope.organizationId),
            eq(contractVersions.id, request.contractVersionId),
            eq(contractVersions.status, 'out_for_signature'),
          ),
        );
      await this.esign.recordEvent(tx, scope, {
        requestId: request.id,
        signerId: signer.id,
        kind: 'declined',
        actor,
        at: now,
        payload: { reason: body.reason },
      });
      await this.audit.record(tx, {
        action: 'contract_signature.declined',
        entityType: 'contract_signature_requests',
        entityId: request.id,
        meta: { signerId: signer.id, reason: body.reason },
      });
      const context = await signingContext(tx, scope, request.id);
      const title = `Contract ${contract.number} was declined`;
      const link = `/contracts/${contract.id}`;
      await this.notify.notifyUser(tx, {
        userId: context.contract.ownerUserId,
        title,
        body: body.reason,
        link,
        dedupeKey: `contract.declined:${request.id}`,
      });
      const [owner] = await tx
        .select({ email: users.email })
        .from(users)
        .where(and(eq(users.tenantId, scope.tenantId), eq(users.id, context.contract.ownerUserId)))
        .limit(1);
      if (owner?.email) {
        await this.notify.notifyEmail(tx, {
          toEmail: owner.email,
          template: 'contract.declined',
          data: {
            contractNumber: contract.number,
            customerName: context.contract.customerName,
            reason: body.reason,
            linkPath: link,
          },
          dedupeKey: `contract.declined.email:${request.id}`,
        });
      }
      return contract.id;
    });
    await this.notify.nudge();
    return this.portalContracts.get(completed);
  }

  async createSignatureImage(contractId: string, raw: unknown): Promise<SignatureImageUpload> {
    const body = parseOr400(SignatureImageFileSchema, raw);
    const { p, scope, actor } = this.portalCaller();
    const result = await withTx(this.db, scope, actor, async (tx) => {
      const { signer } = await this.callerSigner(tx, scope, p, contractId, 'turn');
      const created = await this.documents.create(tx, {
        ownerType: CONTRACT_SIGNER_OWNER_TYPE,
        ownerId: signer.id,
        ...body,
      });
      return {
        ...created,
        uploadPath: `/v1/portal/contracts/${contractId}/signature-image/${created.documentId}/versions/${created.versionId}/content`,
      };
    });
    return result;
  }

  async receiveSignatureImage(
    contractId: string,
    documentId: string,
    versionId: string,
    src: Readable,
    length: number,
  ): Promise<DocumentVersionDto> {
    const { p, scope, actor } = this.portalCaller();
    await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const { signer } = await this.callerSigner(tx, scope, p, contractId, 'turn');
        const [document] = await tx
          .select({ id: documents.id })
          .from(documents)
          .innerJoin(documentVersions, eq(documentVersions.documentId, documents.id))
          .where(
            and(
              eq(documents.tenantId, scope.tenantId),
              eq(documents.organizationId, scope.organizationId),
              eq(documents.id, documentId),
              eq(documents.ownerType, CONTRACT_SIGNER_OWNER_TYPE),
              eq(documents.ownerId, signer.id),
              eq(documentVersions.tenantId, scope.tenantId),
              eq(documentVersions.organizationId, scope.organizationId),
              eq(documentVersions.id, versionId),
            ),
          )
          .limit(1);
        if (document === undefined) throw requestNotFound();
      },
      { audit: 'lazy' },
    );
    return this.documents.receiveContent(versionId, src, length, {
      documentId,
      who: { scope, actor },
    });
  }

  private portalCaller() {
    const p = this.caller.current();
    assertCustomerCaller(p);
    const { scope, actor } = requestTx();
    return { p, scope, actor };
  }

  private async callerSigner(
    tx: DbTransaction,
    scope: TxScope,
    p: ReturnType<PortalCaller['current']>,
    contractId: string,
    mode: 'turn' | 'pending',
  ): Promise<CallerSigner> {
    const partyId = p.partyId;
    if (partyId === null || partyId === '') throw requestNotFound();
    const [contract] = await tx
      .select()
      .from(contracts)
      .where(
        and(
          eq(contracts.tenantId, scope.tenantId),
          eq(contracts.organizationId, scope.organizationId),
          eq(contracts.id, contractId),
          eq(contracts.customerPartyId, partyId),
        ),
      )
      .limit(1);
    if (!contract) throw requestNotFound();
    if (contract.currentVersionId === null) throw requestClosed();
    const request = await openRequestOfVersion(tx, scope, contract.currentVersionId, true);
    if (!request) throw requestClosed();
    const [signer] = await tx
      .select()
      .from(contractSigners)
      .where(
        and(
          eq(contractSigners.tenantId, scope.tenantId),
          eq(contractSigners.organizationId, scope.organizationId),
          eq(contractSigners.requestId, request.id),
          eq(contractSigners.userId, p.userId),
        ),
      )
      .limit(1)
      .for('update');
    if (!signer) throw requestNotFound();
    if (signer.status !== 'pending') throw requestClosed();
    if (mode === 'turn' && (await nextPendingSigner(tx, scope, request.id))?.id !== signer.id)
      throw notYourTurn();
    return { contract, request, signer };
  }
}
