// The owner policy of employee documents (P7 H07, section 8d) with the 12 December 2026 security corrections.
// The documents kernel asks this policy who may read or add files to one `employee_documents` row:
//
// - Reads need the People read grant (`employee.document.read`). `readPermissionOnly` keeps the generic
//   `documents.read` grant from opening an employee file, and HR-only files also need
//   `employee.document.restricted.read`. `ownRoutesOnly` keeps the generic new-version and remove routes away.
// - A writer may see the owner only to upload, so `resource` still answers with a writer's ref; the kernel's own
//   read check (`readPermissionOnly`) is what refuses a writer who is not a reader. Lists and mutations in the
//   module enforce read and write separately.
// - An invisible, removed or principal-less call answers null, and the kernel turns null into 404, so a caller who
//   may not see a file cannot learn that it exists, even with `documents.read`.
// - A row being created is visible to the kernel only inside `withReservation`: request-local asynchronous state
//   bound to the tenant, entity, request principal and the exact creation transaction, cleared on success and
//   failure. A second request for the same owner id fails; a foreign transaction, scope or request never sees it.
// - An existing attachment must name the exact stored kernel document (`documentId`), so no mismatched pointer
//   can receive bytes, gain a version or be removed through this owner.
// - A redeemed download link is reauthorized with `reauthorizeDownload`, which needs no request principal: it
//   verifies the reciprocal owner/document/version identities and the reader's LIVE grants.
import { AsyncLocalStorage } from 'node:async_hooks';

import type { EmployeeDocumentVisibility } from '@bos/contracts';
import { documents, documentVersions, employeeDocuments, employees, scoped } from '@bos/db';
import { ConflictException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';

import { can } from '../../platform/authz/can';
import type { Principal, ResourceRef } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { READ_ONLY, requestTx, withTx, type Actor, type TxScope } from '../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../platform/documents/documents.ports';
import { currentPrincipal } from '../../platform/tenancy/request-context';
import { EmployeeDocumentAccess } from './employee-document-access';

export const EMPLOYEE_DOCUMENT_OWNER_TYPE = 'employee_document';

/** What the policy knows about an owner row, read from the database or taken from a reservation. */
export interface EmployeeDocumentOwner {
  employeeId: string;
  employeeUserId: string | null;
  /** The kernel document stored on the row; null while the row is still being created. */
  documentId: string | null;
  visibility: EmployeeDocumentVisibility;
  status: 'active' | 'superseded' | 'removed';
}

/** One creation in flight, bound to its request principal and its exact transaction. */
interface Reservation {
  readonly ownerKey: string;
  readonly owner: EmployeeDocumentOwner;
  readonly tenantId: string;
  readonly organizationId: string;
  readonly actorKind: Actor['kind'];
  readonly actorId: string;
  readonly tx: DbTransaction;
  readonly principal: Principal;
  /** Cleared in `finally`; detached asynchronous work that still sees the store must not reserve anything. */
  active: boolean;
}

@Injectable()
export class EmployeeDocumentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = EMPLOYEE_DOCUMENT_OWNER_TYPE;
  readonly uploadPermission = 'employee.document.write' as const;
  readonly readPermission = 'employee.document.read' as const;
  /** `employee.document.read` is required; `documents.read` alone does not open an employee file. */
  readonly readPermissionOnly = true;
  /** The generic new-version and remove routes refuse these files; the module's own routes change them. */
  readonly ownRoutesOnly = true;

  private readonly pending = new Map<string, Reservation>();
  private readonly reservations = new AsyncLocalStorage<Reservation>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly access: EmployeeDocumentAccess,
  ) {}

  /**
   * Makes a row that is being created visible to the kernel for exactly the enclosed `work`: same normalized
   * tenant and entity, same bound principal, same transaction. `work` runs inside the request-local store; the
   * reservation is removed from `pending` and its `active` flag cleared on success and on failure. A second
   * reservation for the same owner id while one is pending is refused.
   */
  async withReservation<T>(
    scope: TxScope,
    actor: Actor,
    tx: DbTransaction,
    ownerId: string,
    owner: EmployeeDocumentOwner,
    work: () => Promise<T>,
  ): Promise<T> {
    const ownerKey = ownerId.toLowerCase();
    if (this.pending.has(ownerKey)) throw alreadyReserved();
    const principal = currentPrincipal();
    if (principal === undefined || principal.userId !== actor.id) throw noPermission();
    const reservation: Reservation = {
      ownerKey,
      owner,
      tenantId: scope.tenantId.toLowerCase(),
      organizationId: scope.organizationId.toLowerCase(),
      actorKind: actor.kind,
      actorId: actor.id,
      tx,
      principal,
      active: true,
    };
    this.pending.set(ownerKey, reservation);
    try {
      return await this.reservations.run(reservation, work);
    } finally {
      reservation.active = false;
      if (this.pending.get(ownerKey) === reservation) this.pending.delete(ownerKey);
    }
  }

  /**
   * The record's ref for authz, or null when it is invisible: missing, removed, or the bound principal may
   * neither read (with the restricted grant for an HR-only file) nor write it. A writer gets the ref so the
   * kernel's upload check can pass; a read still needs `employee.document.read` (`readPermissionOnly`).
   */
  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const owner = await this.load(scope, ownerId);
    if (owner === null || owner.status === 'removed') return null;
    const principal = currentPrincipal();
    if (principal === undefined) return null;
    const ref = this.refOf(scope, owner);
    const mayRead = can(principal, 'employee.document.read', ref).allowed;
    const mayWrite = can(principal, 'employee.document.write', ref).allowed;
    if (!mayRead && !mayWrite) return null;
    if (
      owner.visibility === 'hr_only' &&
      !can(principal, 'employee.document.restricted.read', ref).allowed
    )
      return null;
    return ref;
  }

  /**
   * Whether the owner still takes an attachment. Without a `documentId` (the kernel is creating a document for
   * this owner) only a live reservation in this exact transaction passes, so the generic create cannot hang a
   * second kernel document off an existing row. With a `documentId` (receive, new version, remove) the row must
   * be active and store exactly that kernel document.
   */
  async canAttach(
    scope: TxScope,
    ownerId: string,
    tx?: DbTransaction,
    documentId?: string,
  ): Promise<boolean> {
    if (documentId === undefined) return this.reserved(scope, ownerId.toLowerCase(), tx) !== null;
    const owner = await this.load(scope, ownerId, tx);
    if (owner === null || owner.status !== 'active' || owner.documentId === null) return false;
    return owner.documentId.toLowerCase() === documentId.toLowerCase();
  }

  /** No background job adds files to an employee document: every file is uploaded by HR. */
  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }

  /**
   * A redeemed download token is reauthorized against the row as it is now. There is no request principal on the
   * public download route, so the reader is resolved from live user, membership and role rows in `tx`. The
   * owner, kernel document, version and reader must all agree, and the reader must hold `employee.document.read`
   * now (plus the restricted grant for an HR-only file); a revoked role, a deactivated user, a changed employee
   * login or a foreign scope answers false. Declared on `DocumentOwnerPolicy` by the kernel slice.
   */
  async reauthorizeDownload(
    tx: DbTransaction,
    scope: TxScope,
    ownerId: string,
    documentId: string,
    versionId: string,
    readerUserId: string,
  ): Promise<boolean> {
    const ownerKey = ownerId.toLowerCase();
    const owner = await this.load(scope, ownerKey, tx);
    if (owner === null || owner.status === 'removed' || owner.documentId === null) return false;
    if (owner.documentId.toLowerCase() !== documentId.toLowerCase()) return false;

    const [version] = await tx
      .select({ id: documentVersions.id })
      .from(documentVersions)
      .where(
        scoped(scope).where(
          documentVersions,
          and(
            eq(documentVersions.id, versionId.toLowerCase()),
            eq(documentVersions.documentId, owner.documentId),
          ),
        ),
      )
      .limit(1);
    if (version === undefined) return false;

    const [document] = await tx
      .select({
        ownerType: documents.ownerType,
        ownerId: documents.ownerId,
        removedAt: documents.removedAt,
      })
      .from(documents)
      .where(scoped(scope).where(documents, eq(documents.id, owner.documentId)))
      .limit(1);
    if (
      document === undefined ||
      document.ownerType !== EMPLOYEE_DOCUMENT_OWNER_TYPE ||
      document.ownerId.toLowerCase() !== ownerKey ||
      document.removedAt !== null
    )
      return false;

    const reader = await this.access.reader(tx, scope, readerUserId);
    if (reader === null) return false;
    if (reader.tenantId !== scope.tenantId || reader.organizationId !== scope.organizationId)
      return false;
    return this.mayRead(reader, owner, this.refOf(scope, owner));
  }

  /** The reader grant an HR-only file also needs; shared by `resource` and the download reauthorization. */
  private mayRead(principal: Principal, owner: EmployeeDocumentOwner, ref: ResourceRef): boolean {
    if (!can(principal, 'employee.document.read', ref).allowed) return false;
    if (
      owner.visibility === 'hr_only' &&
      !can(principal, 'employee.document.restricted.read', ref).allowed
    )
      return false;
    return true;
  }

  private refOf(scope: TxScope, owner: EmployeeDocumentOwner): ResourceRef {
    return {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      ownerUserId: owner.employeeUserId ?? undefined,
    };
  }

  /**
   * The live reservation for this owner, or null. It is honoured only by the same normalized tenant and entity,
   * the same bound principal, and (when the caller has one) the exact creation transaction; the `active` flag
   * already fails closed for asynchronous work that outlived `withReservation`. `resource` has no transaction
   * parameter, so it relies on the store being entered only by `withReservation`.
   */
  private reserved(
    scope: TxScope,
    ownerKey: string,
    tx?: DbTransaction,
  ): EmployeeDocumentOwner | null {
    const reservation = this.reservations.getStore();
    if (reservation === undefined || !reservation.active) return null;
    if (reservation.ownerKey !== ownerKey) return null;
    if (reservation.tenantId !== scope.tenantId.toLowerCase()) return null;
    if (reservation.organizationId !== scope.organizationId.toLowerCase()) return null;
    if (reservation.principal !== currentPrincipal()) return null;
    try {
      const actor = requestTx().actor;
      if (actor.kind !== reservation.actorKind || actor.id !== reservation.actorId) return null;
    } catch {
      return null;
    }
    if (tx !== undefined && tx !== reservation.tx) return null;
    return reservation.owner;
  }

  /**
   * The owner row, with the reservation first. A `tx` read locks the row FOR SHARE, so the answer holds for the
   * rest of the caller's mutation. Without one, it is a plain read in its own READ_ONLY transaction: the read
   * needs a request principal because row-level security hides every row from a bare pool read, and a share lock
   * held by that separate transaction would add nothing while it could deadlock against the caller's own lock.
   * A policy call outside a request answers null (the worker and the public download route never read through
   * `resource`).
   */
  private async load(
    scope: TxScope,
    ownerId: string,
    tx?: DbTransaction,
  ): Promise<EmployeeDocumentOwner | null> {
    const ownerKey = ownerId.toLowerCase();
    const reserved = this.reserved(scope, ownerKey, tx);
    if (reserved !== null) return reserved;

    const select = (q: DbTransaction) =>
      q
        .select({
          employeeId: employeeDocuments.employeeId,
          documentId: employeeDocuments.documentId,
          visibility: employeeDocuments.visibility,
          status: employeeDocuments.status,
          employeeUserId: employees.userId,
        })
        .from(employeeDocuments)
        .innerJoin(
          employees,
          and(
            eq(employees.tenantId, employeeDocuments.tenantId),
            eq(employees.organizationId, employeeDocuments.organizationId),
            eq(employees.id, employeeDocuments.employeeId),
          ),
        )
        .where(scoped(scope).where(employeeDocuments, eq(employeeDocuments.id, ownerKey)))
        .limit(1);

    if (tx !== undefined) {
      const [row] = await select(tx).for('share');
      return row ?? null;
    }

    let actor: Actor;
    try {
      actor = requestTx().actor;
    } catch {
      return null;
    }
    const [row] = await withTx(this.db, scope, actor, (q) => select(q), READ_ONLY);
    return row ?? null;
  }
}

const alreadyReserved = () =>
  new ConflictException({
    code: 'conflict',
    message: 'This employee document is already being created',
  });

const noPermission = () =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: 'no_permission' });
