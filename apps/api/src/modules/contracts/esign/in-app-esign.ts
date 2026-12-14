import type { SignatureRequestDto } from '@bos/contracts';
import {
  contractSignatureEvents,
  contractSignatureRequests,
  contractSigners,
  contractVersions,
  users,
} from '@bos/db';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import type { DbTransaction } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';
import { requestNotFound, requestClosed } from './esign.errors';
import type {
  CreateSignatureRequestInput,
  ESignAdapter,
  SignatureEventInput,
} from './esign.adapter';
import { maskEmail } from './signing-code';

const scopedRequest = (scope: TxScope, id: string) =>
  and(
    eq(contractSignatureRequests.tenantId, scope.tenantId),
    eq(contractSignatureRequests.organizationId, scope.organizationId),
    eq(contractSignatureRequests.id, id),
  );
const nameOf = (user: { displayName: string | null; email: string | null } | undefined) =>
  user?.displayName ?? user?.email ?? 'Unnamed user';

@Injectable()
export class InAppESign implements ESignAdapter {
  readonly key = 'in_app' as const;

  constructor(private readonly audit: AuditService) {}

  async createRequest(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: CreateSignatureRequestInput,
  ): Promise<{ requestId: string }> {
    if (actor.kind !== 'user') throw new Error('a signing request is sent by a user');
    const [request] = await tx
      .insert(contractSignatureRequests)
      .values({
        ...scope,
        contractVersionId: input.contractVersionId,
        documentSha256: input.documentSha256,
        expiresAt: input.expiresAt,
        sentBy: actor.id,
      })
      .returning({ id: contractSignatureRequests.id });
    if (request === undefined) throw new Error('Signing request insert returned no row');

    await tx.insert(contractSigners).values(
      input.signers.map((signer, index) => ({
        ...scope,
        requestId: request.id,
        seq: index + 1,
        party: signer.party,
        userId: signer.userId,
        name: signer.name,
        email: signer.email,
        title: signer.title,
      })),
    );
    const at = new Date();
    await this.recordEvent(tx, scope, {
      requestId: request.id,
      signerId: null,
      kind: 'created',
      actor,
      at,
    });
    await this.recordEvent(tx, scope, {
      requestId: request.id,
      signerId: null,
      kind: 'sent',
      actor,
      at,
    });
    return { requestId: request.id };
  }

  async recordEvent(tx: DbTransaction, scope: TxScope, input: SignatureEventInput): Promise<void> {
    await tx.insert(contractSignatureEvents).values({
      ...scope,
      requestId: input.requestId,
      signerId: input.signerId,
      kind: input.kind,
      at: input.at,
      actorKind: input.actor.kind === 'user' ? 'user' : 'system',
      actorId: input.actor.id,
      ip: input.actor.ip ?? null,
      payload: input.payload ?? {},
    });
  }

  async status(tx: DbTransaction, scope: TxScope, requestId: string): Promise<SignatureRequestDto> {
    const [request] = await tx
      .select()
      .from(contractSignatureRequests)
      .where(scopedRequest(scope, requestId))
      .limit(1);
    if (request === undefined) throw requestNotFound();

    const signers = await tx
      .select()
      .from(contractSigners)
      .where(
        and(
          eq(contractSigners.tenantId, scope.tenantId),
          eq(contractSigners.organizationId, scope.organizationId),
          eq(contractSigners.requestId, requestId),
        ),
      )
      .orderBy(asc(contractSigners.seq));
    const events = await tx
      .select()
      .from(contractSignatureEvents)
      .where(
        and(
          eq(contractSignatureEvents.tenantId, scope.tenantId),
          eq(contractSignatureEvents.organizationId, scope.organizationId),
          eq(contractSignatureEvents.requestId, requestId),
        ),
      )
      .orderBy(asc(contractSignatureEvents.at), asc(contractSignatureEvents.id));

    const actorIds = [
      request.sentBy,
      ...events.filter((event) => event.actorKind === 'user').map((event) => event.actorId),
    ];
    const actorRows =
      actorIds.length === 0
        ? []
        : await tx
            .select({ id: users.id, displayName: users.displayName, email: users.email })
            .from(users)
            .where(and(eq(users.tenantId, scope.tenantId), inArray(users.id, actorIds)));
    const actorNames = new Map(actorRows.map((user) => [user.id, nameOf(user)]));
    const signerNames = new Map(signers.map((signer) => [signer.id, signer.name]));

    return {
      id: request.id,
      status: request.status,
      documentSha256: request.documentSha256.toString('hex'),
      expiresAt: request.expiresAt.toISOString(),
      sentAt: request.sentAt.toISOString(),
      sentByName: actorNames.get(request.sentBy) ?? 'Unnamed user',
      signers: signers.map((signer) => ({
        id: signer.id,
        seq: signer.seq,
        party: signer.party,
        name: signer.name,
        title: signer.title,
        emailMasked: maskEmail(signer.email),
        status: signer.status,
        method: signer.method,
        signedAt: signer.signedAt?.toISOString() ?? null,
        declineReason: signer.declineReason,
        isCaller: false,
      })),
      events: events.map((event) => ({
        id: event.id,
        kind: event.kind,
        at: event.at.toISOString(),
        actorName:
          event.actorKind === 'system'
            ? 'System'
            : (actorNames.get(event.actorId) ?? 'Unnamed user'),
        signerName: event.signerId === null ? null : (signerNames.get(event.signerId) ?? null),
      })),
      completedAt: request.completedAt?.toISOString() ?? null,
      completedSha256: request.completedSha256?.toString('hex') ?? null,
      voidReason: request.voidReason,
      version: request.version,
    };
  }

  async completedCopy(
    tx: DbTransaction,
    scope: TxScope,
    requestId: string,
  ): Promise<{ documentId: string; sha256Hex: string } | null> {
    const [request] = await tx
      .select({
        documentId: contractSignatureRequests.completedDocumentId,
        sha256: contractSignatureRequests.completedSha256,
      })
      .from(contractSignatureRequests)
      .where(scopedRequest(scope, requestId))
      .limit(1);
    if (request === undefined) throw requestNotFound();
    if (request.documentId === null || request.sha256 === null) return null;
    return { documentId: request.documentId, sha256Hex: request.sha256.toString('hex') };
  }

  async void(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    requestId: string,
    reason: string,
  ): Promise<void> {
    const [request] = await tx
      .select()
      .from(contractSignatureRequests)
      .where(scopedRequest(scope, requestId))
      .limit(1)
      .for('update');
    if (request === undefined) throw requestNotFound();
    if (request.status !== 'sent' && request.status !== 'partially_signed') throw requestClosed();

    const now = new Date();
    await tx
      .update(contractSignatureRequests)
      .set({
        status: 'voided',
        voidReason: reason,
        voidedBy: actor.id,
        voidedAt: now,
        updatedAt: now,
        version: sql`${contractSignatureRequests.version} + 1`,
      })
      .where(scopedRequest(scope, requestId));
    await tx
      .update(contractVersions)
      .set({ status: 'approved', updatedAt: now, version: sql`${contractVersions.version} + 1` })
      .where(
        and(
          eq(contractVersions.tenantId, scope.tenantId),
          eq(contractVersions.organizationId, scope.organizationId),
          eq(contractVersions.id, request.contractVersionId),
          eq(contractVersions.status, 'out_for_signature'),
        ),
      );
    await this.recordEvent(tx, scope, {
      requestId,
      signerId: null,
      kind: 'voided',
      actor,
      at: now,
      payload: { reason },
    });
    await this.audit.record(tx, {
      action: 'contract_signature.voided',
      entityType: 'contract_signature_requests',
      entityId: requestId,
      meta: { reason },
    });
  }
}
