import type { CountersignBody } from '@bos/contracts';
import {
  CONTRACT_SIGNATURE_OPEN_STATUSES,
  contractSignatureRequests,
  contractSigners,
  contractVersions,
  contracts,
  customers,
  documents,
  documentVersions,
  users,
} from '@bos/db';
import { and, asc, count, eq, isNull, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import type { DbTransaction } from '../../../platform/db/db.module';
import { updateVersioned } from '../../../platform/db/idempotency';
import { type Actor, type TxScope } from '../../../platform/db/tx';
import { readBranding } from '../../../platform/settings/company-branding';
import { readSetting } from '../../../platform/settings/settings.service';
import { kathmanduDateString } from '@bos/locale';
import { NotifyService } from '../../../platform/notify/notify.service';
import { CONTRACT_SIGNER_OWNER_TYPE } from './signer-owner.policy';
import {
  hashMismatch,
  notYourTurn,
  requestClosed,
  requestNotFound,
  badSignatureImage,
} from './esign.errors';
import { InAppESign } from './in-app-esign';

export type SignatureRequestRow = typeof contractSignatureRequests.$inferSelect;
export type ContractSignerRow = typeof contractSigners.$inferSelect;

export interface SignStepDeps {
  esign: InAppESign;
  audit: AuditService;
  notify: NotifyService;
}

export interface SigningContext {
  contract: { id: string; number: string; ownerUserId: string; customerName: string };
  companyName: string;
  switchOn: boolean;
}

const scopeRequest = (scope: TxScope, requestId: string) =>
  and(
    eq(contractSignatureRequests.tenantId, scope.tenantId),
    eq(contractSignatureRequests.organizationId, scope.organizationId),
    eq(contractSignatureRequests.id, requestId),
  );

export async function lockOpenRequest(
  tx: DbTransaction,
  scope: TxScope,
  requestId: string,
): Promise<SignatureRequestRow> {
  const [request] = await tx
    .select()
    .from(contractSignatureRequests)
    .where(scopeRequest(scope, requestId))
    .limit(1)
    .for('update');
  if (request === undefined) throw requestNotFound();
  if (!(CONTRACT_SIGNATURE_OPEN_STATUSES as readonly string[]).includes(request.status))
    throw requestClosed();
  return request;
}

export async function openRequestOfVersion(
  tx: DbTransaction,
  scope: TxScope,
  versionId: string,
  lock: boolean,
): Promise<SignatureRequestRow | undefined> {
  let query = tx
    .select()
    .from(contractSignatureRequests)
    .where(
      and(
        eq(contractSignatureRequests.tenantId, scope.tenantId),
        eq(contractSignatureRequests.organizationId, scope.organizationId),
        eq(contractSignatureRequests.contractVersionId, versionId),
        sql`${contractSignatureRequests.status} IN ('sent', 'partially_signed')`,
      ),
    )
    .limit(1);
  if (lock) query = query.for('update');
  const [request] = await query;
  return request;
}

export async function nextPendingSigner(
  tx: DbTransaction,
  scope: TxScope,
  requestId: string,
): Promise<ContractSignerRow | undefined> {
  const [signer] = await tx
    .select()
    .from(contractSigners)
    .where(
      and(
        eq(contractSigners.tenantId, scope.tenantId),
        eq(contractSigners.organizationId, scope.organizationId),
        eq(contractSigners.requestId, requestId),
        eq(contractSigners.status, 'pending'),
      ),
    )
    .orderBy(asc(contractSigners.seq))
    .limit(1);
  return signer;
}

export async function signingContext(
  tx: DbTransaction,
  scope: TxScope,
  requestId: string,
): Promise<SigningContext> {
  const [row] = await tx
    .select({
      contractId: contracts.id,
      number: contracts.number,
      ownerUserId: contracts.ownerUserId,
      customerPartyId: contracts.customerPartyId,
    })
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
    .where(scopeRequest(scope, requestId))
    .limit(1);
  if (row === undefined) throw requestNotFound();
  const [customer] = await tx
    .select({ name: customers.legalName })
    .from(customers)
    .where(
      and(
        eq(customers.tenantId, scope.tenantId),
        eq(customers.organizationId, scope.organizationId),
        eq(customers.id, row.customerPartyId),
      ),
    )
    .limit(1);
  const [branding, switchSetting] = await Promise.all([
    readBranding(tx, scope),
    readSetting(tx, scope, 'outbound.contract_signing'),
  ]);
  return {
    contract: {
      id: row.contractId,
      number: row.number,
      ownerUserId: row.ownerUserId,
      customerName: customer?.name ?? '',
    },
    companyName: branding.displayName ?? 'Your supplier',
    switchOn: switchSetting.value === true,
  };
}

export async function applySignature(
  tx: DbTransaction,
  scope: TxScope,
  actor: Actor,
  deps: SignStepDeps,
  input: {
    request: SignatureRequestRow;
    signer: ContractSignerRow;
    body: CountersignBody;
    authTime: Date | null;
    now: Date;
    ctx: SigningContext;
  },
): Promise<{ completed: boolean }> {
  const { request, signer, body, now, ctx } = input;
  if (body.documentSha256 !== request.documentSha256.toString('hex')) throw hashMismatch();

  if (body.method === 'drawn') {
    const [image] = await tx
      .select({ status: documentVersions.status })
      .from(documents)
      .innerJoin(documentVersions, eq(documentVersions.id, documents.currentVersionId))
      .where(
        and(
          eq(documents.tenantId, scope.tenantId),
          eq(documents.organizationId, scope.organizationId),
          eq(documents.id, body.signatureDocumentId!),
          eq(documents.ownerType, CONTRACT_SIGNER_OWNER_TYPE),
          eq(documents.ownerId, signer.id),
          isNull(documents.removedAt),
          eq(documentVersions.tenantId, scope.tenantId),
          eq(documentVersions.organizationId, scope.organizationId),
        ),
      )
      .limit(1);
    if (image === undefined || (image.status !== 'quarantined' && image.status !== 'clean'))
      throw badSignatureImage();
  }

  await updateVersioned(tx, contractSigners, signer.id, signer.version, {
    status: 'signed',
    method: body.method,
    typedName: body.method === 'typed' ? body.typedName! : null,
    signatureDocumentId: body.method === 'drawn' ? body.signatureDocumentId! : null,
    signedAt: now,
    ip: actor.ip ?? null,
    userAgent: actor.userAgent ?? null,
    authTime: input.authTime,
    consentTextVersion: body.consentTextVersion,
    codeHash: null,
    codeExpiresAt: null,
    updatedAt: now,
  });
  await deps.esign.recordEvent(tx, scope, {
    requestId: request.id,
    signerId: signer.id,
    kind: 'signed',
    actor,
    at: now,
    payload: { method: body.method },
  });
  await deps.audit.record(tx, {
    action: 'contract_signature.signed',
    entityType: 'contract_signature_requests',
    entityId: request.id,
    meta: { signerId: signer.id, seq: signer.seq, party: signer.party, method: body.method },
  });

  const next = await nextPendingSigner(tx, scope, request.id);
  if (next === undefined) {
    await tx
      .update(contractSignatureRequests)
      .set({
        status: 'completed',
        completedAt: now,
        updatedAt: now,
        version: sql`${contractSignatureRequests.version} + 1`,
      })
      .where(scopeRequest(scope, request.id));
    await tx
      .update(contractVersions)
      .set({
        status: 'signed',
        signedAt: now,
        signedVia: 'in_app',
        updatedAt: now,
        version: sql`${contractVersions.version} + 1`,
      })
      .where(
        and(
          eq(contractVersions.tenantId, scope.tenantId),
          eq(contractVersions.organizationId, scope.organizationId),
          eq(contractVersions.id, request.contractVersionId),
          eq(contractVersions.status, 'out_for_signature'),
        ),
      );
    const [total] = await tx
      .select({ total: count() })
      .from(contractSigners)
      .where(
        and(
          eq(contractSigners.tenantId, scope.tenantId),
          eq(contractSigners.organizationId, scope.organizationId),
          eq(contractSigners.requestId, request.id),
        ),
      );
    await deps.esign.recordEvent(tx, scope, {
      requestId: request.id,
      signerId: null,
      kind: 'completed',
      actor,
      at: now,
    });
    await deps.audit.record(tx, {
      action: 'contract_signature.completed',
      entityType: 'contract_signature_requests',
      entityId: request.id,
      meta: { signers: total?.total ?? 0 },
    });
    const title = `Contract ${ctx.contract.number} is signed by everyone`;
    const link = `/contracts/${ctx.contract.id}`;
    const bodyText = 'The executed copy is being prepared.';
    await deps.notify.notifyUser(tx, {
      userId: ctx.contract.ownerUserId,
      title,
      body: bodyText,
      link,
      dedupeKey: `contract.completed:${request.id}:${ctx.contract.ownerUserId}`,
    });
    await deps.notify.notifyRole(tx, 'finance', {
      title,
      body: bodyText,
      link,
      dedupeKey: `contract.completed:${request.id}`,
    });
    const [owner] = await tx
      .select({ email: users.email })
      .from(users)
      .where(and(eq(users.tenantId, scope.tenantId), eq(users.id, ctx.contract.ownerUserId)))
      .limit(1);
    if (owner?.email !== null && owner?.email !== undefined) {
      await deps.notify.notifyEmail(tx, {
        toEmail: owner.email,
        template: 'contract.completed',
        data: {
          contractNumber: ctx.contract.number,
          customerName: ctx.contract.customerName,
          linkPath: link,
        },
        dedupeKey: `contract.completed.email:${request.id}`,
      });
    }
    return { completed: true };
  }

  if (request.status === 'sent') {
    await tx
      .update(contractSignatureRequests)
      .set({
        status: 'partially_signed',
        updatedAt: now,
        version: sql`${contractSignatureRequests.version} + 1`,
      })
      .where(scopeRequest(scope, request.id));
  }
  await deps.notify.notifyUser(tx, {
    userId: ctx.contract.ownerUserId,
    title: `${signer.name} signed contract ${ctx.contract.number}`,
    body: 'The next signer has been asked to sign.',
    link: `/contracts/${ctx.contract.id}`,
    dedupeKey: `contract.signed:${request.id}:${signer.id}`,
  });
  await notifyTurn(tx, scope, deps, {
    request,
    signer: next,
    ctx,
    reminder: false,
    dedupeSuffix: '',
  });
  return { completed: false };
}

export async function notifyTurn(
  tx: DbTransaction,
  scope: TxScope,
  deps: SignStepDeps,
  input: {
    request: SignatureRequestRow;
    signer: ContractSignerRow | undefined;
    ctx: SigningContext;
    reminder: boolean;
    dedupeSuffix: string;
  },
): Promise<void> {
  const { signer, request, ctx } = input;
  if (signer === undefined) return;
  if (signer.party === 'customer') {
    if (!ctx.switchOn) return;
    const template = input.reminder ? 'contract.signing_reminder' : 'contract.signing_requested';
    await deps.notify.notifyEmail(tx, {
      toEmail: signer.email,
      template,
      data: {
        contractNumber: ctx.contract.number,
        companyName: ctx.companyName,
        expiresOn: kathmanduDateString(request.expiresAt),
        linkPath: `/contracts/${ctx.contract.id}/sign`,
      },
      dedupeKey: `${template}:${request.id}:${signer.id}${input.dedupeSuffix}`,
    });
    return;
  }
  await deps.notify.notifyUser(tx, {
    userId: signer.userId,
    title: `Contract ${ctx.contract.number} is ready for your signature`,
    body: 'Open the contract and countersign it.',
    link: `/contracts/${ctx.contract.id}`,
    dedupeKey: `contract.countersign_requested:${request.id}:${signer.id}${input.dedupeSuffix}`,
  });
}
