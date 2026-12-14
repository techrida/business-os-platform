// The employee documents themselves (P7 unit H07, spec section 8e) with the 12 December 2026 security corrections.
// One file of an employee's record: the row is this module's, the bytes are the documents kernel's (owner type
// `employee_document`, owner id = employee_documents.id).
//
// - Authority is split: a list needs the ACTUAL `employee.document.read` on the employee, every mutation the
//   ACTUAL `employee.document.write`. A caller without it gets 404, so the record is invisible rather than refused.
// - An HR-only file (the row as stored, or the visibility a create or edit proposes) also needs
//   `employee.document.restricted.read` on the employee: 404 when the row itself is invisible, 403 when a write
//   would make it HR-only.
// - Every lookup is scoped through scoped(), so another tenant or entity sees nothing; every missed or hidden
//   lookup is a 404 before the body is validated, so a foreign id cannot be probed with a body error.
// - Create writes the employee_documents row, the kernel document and its first version in ONE transaction: the
//   row is only visible to the kernel inside `withReservation`, which releases it on success and on failure. The
//   employee row is locked and the type checked before anything is written; a retired type, a stray date or any
//   other refusal rolls the whole thing back.
// - Remove takes the kernel document away BEFORE the row stops being active (its canAttach needs the row active),
//   and the stored bytes are cleaned up only after the commit. A stale version rolls every step back.
import { randomUUID } from 'node:crypto';

import {
  CreateEmployeeDocumentBodySchema,
  PeopleVersionBodySchema,
  UpdateEmployeeDocumentBodySchema,
  type CreatedEmployeeDocumentDto,
  type EmployeeDocumentDto,
} from '@bos/contracts';
import {
  documents as documentsTable,
  documentVersions,
  employeeDocuments,
  employeeDocumentTypes,
  employees,
  scoped,
} from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import type { ZodType } from 'zod';

import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { DocumentsService } from '../../platform/documents/documents.service';
import { currentPrincipal } from '../../platform/tenancy/request-context';
import { employeeResource } from '../employees/employees.rules';
import { EmployeesService } from '../employees/employees.service';
import { EmployeeDocumentsCaller } from './employee-documents.caller';
import {
  EMPLOYEE_DOCUMENT_EXPIRY_NOTICE_DAYS,
  toDocumentDto,
  type EmployeeDocumentRow,
  type EmployeeDocumentTypeRow,
  type LatestVersion,
} from './employee-documents.rules';
import {
  EMPLOYEE_DOCUMENT_OWNER_TYPE,
  EmployeeDocumentOwnerPolicy,
  type EmployeeDocumentOwner,
} from './employee-document.policy';

const employeeNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Employee not found' });

const documentNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Document not found' });

const typeNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Document type not found' });

const typeRetired = () =>
  new ConflictException({
    code: 'document_type_retired',
    message: 'This document type is retired',
  });

const forbidden = () =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: 'no_permission' });

/** A contract violation is a 400; the body is parsed only after the scoped record lookup. */
function parseBody<T>(schema: ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestException(
      parsed.error.issues
        .map((issue) =>
          issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message,
        )
        .join('; '),
    );
  }
  return parsed.data;
}

/** The database's date order check is a 400, mapped outside the transaction it rolled back. */
function mapDatesCheck(error: unknown): unknown {
  const pg = (error as { cause?: { code?: string; constraint?: string } }).cause;
  if (pg?.code === '23514' && pg.constraint === 'employee_documents_dates_check') {
    return new BadRequestException({
      code: 'bad_request',
      message: 'The expiry date is before the issue date',
    });
  }
  return error;
}

/** What one employee's record answers the caller's authority: the split read/write checks and the restricted one. */
interface EmployeeAccess {
  mayRead: boolean;
  mayWrite: boolean;
  /** May read and write this employee's HR-only files (`employee.document.restricted.read`). */
  restricted: boolean;
}

@Injectable()
export class EmployeeDocumentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeeDocumentsCaller,
    private readonly employees: EmployeesService,
    private readonly documents: DocumentsService,
    private readonly policy: EmployeeDocumentOwnerPolicy,
  ) {}

  /**
   * The files of one employee the caller may read. Read authority is required: a caller who may only write this
   * employee's record gets 404, exactly like one who may do neither. HR-only rows are left out without the
   * restricted grant, and removed rows always.
   */
  list(employeeId: string): Promise<EmployeeDocumentDto[]> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const access = await this.access(tx, scope, principal, employeeId);
        if (!access.mayRead) throw employeeNotFound();
        const t = employeeDocuments;
        const hidden = access.restricted ? undefined : eq(t.visibility, 'shared_with_employee');
        const rows = await tx
          .select({ row: t, typeName: employeeDocumentTypes.name })
          .from(t)
          .innerJoin(
            employeeDocumentTypes,
            and(
              eq(employeeDocumentTypes.tenantId, t.tenantId),
              eq(employeeDocumentTypes.organizationId, t.organizationId),
              eq(employeeDocumentTypes.id, t.docTypeId),
            ),
          )
          .where(
            scoped(scope).where(
              t,
              and(eq(t.employeeId, employeeId), ne(t.status, 'removed'), hidden),
            ),
          )
          .orderBy(desc(t.createdAt), asc(t.id));
        const latest = await this.latestVersions(
          tx,
          scope,
          rows.map((row) => row.row.documentId),
        );
        return rows.map(({ row, typeName }) =>
          toDocumentDto(row, typeName, latest.get(row.documentId) ?? null),
        );
      },
      READ_ONLY,
    );
  }

  /**
   * The upload flow: the employee_documents row, the kernel document and its first version in one transaction.
   * The bytes follow on `uploadPath` (the kernel's content route, which re-reads the committed row through the
   * policy). The employee row is locked and the type checked before anything is written; the reservation is
   * released on success and on failure, so a never-created row is never reachable.
   */
  async create(employeeId: string, body: unknown): Promise<CreatedEmployeeDocumentDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const access = await this.access(tx, scope, principal, employeeId);
        if (!access.mayWrite) throw employeeNotFound();
        // Locked: an exit purge cannot slip between this check and the file it now keeps.
        const employee = await this.employees.findRow(tx, scope, employeeId, true);
        if (employee === null) throw employeeNotFound();
        const parsed = parseBody(CreateEmployeeDocumentBodySchema, body);
        const type = await this.loadType(tx, scope, parsed.docTypeId);
        const visibility = parsed.visibility ?? type.defaultVisibility;
        if (visibility === 'hr_only' && !access.restricted) throw forbidden();

        const rowId = randomUUID();
        const owner: EmployeeDocumentOwner = {
          employeeId,
          employeeUserId: employee.userId,
          documentId: null,
          visibility,
          status: 'active',
        };
        const created = await this.policy.withReservation(scope, actor, tx, rowId, owner, () =>
          this.documents.create(tx, {
            ownerType: EMPLOYEE_DOCUMENT_OWNER_TYPE,
            ownerId: rowId,
            filename: parsed.filename,
            declaredMime: parsed.declaredMime,
            sizeBytes: parsed.sizeBytes,
          }),
        );
        const [row] = await tx
          .insert(employeeDocuments)
          .values({
            id: rowId,
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            employeeId,
            documentId: created.documentId,
            docTypeId: type.id,
            visibility,
            issuedOn: parsed.issuedOn ?? null,
            expiresOn: parsed.expiresOn ?? null,
            addedBy: actor.id,
          })
          .returning();
        return {
          document: toDocumentDto(row!, type.name, {
            id: created.versionId,
            filename: parsed.filename,
            sizeBytes: parsed.sizeBytes,
            status: 'awaiting_content',
          }),
          versionId: created.versionId,
          uploadPath: created.uploadPath,
        };
      });
    } catch (error) {
      throw mapDatesCheck(error);
    }
  }

  /**
   * The dates, type and visibility of one file. An invisible (HR-only without the restricted grant), removed or
   * unknown document is a 404 before the body is validated. A new expiry date clears the notice mark, so the new
   * date earns a new notice.
   */
  async update(employeeId: string, docId: string, body: unknown): Promise<EmployeeDocumentDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const access = await this.access(tx, scope, principal, employeeId);
        if (!access.mayWrite) throw employeeNotFound();
        const doc = await this.findDoc(tx, scope, employeeId, docId, true);
        if (doc === null || doc.status === 'removed') throw documentNotFound();
        if (doc.visibility === 'hr_only' && !access.restricted) throw documentNotFound();

        const parsed = parseBody(UpdateEmployeeDocumentBodySchema, body);
        const next = parsed.document;
        if (next.docTypeId !== undefined && next.docTypeId !== doc.docTypeId) {
          await this.loadType(tx, scope, next.docTypeId);
        }
        if (next.visibility === 'hr_only' && !access.restricted) throw forbidden();

        const set: Partial<typeof employeeDocuments.$inferInsert> = { updatedAt: new Date() };
        if (next.docTypeId !== undefined) set.docTypeId = next.docTypeId;
        if (next.visibility !== undefined) set.visibility = next.visibility;
        if (next.issuedOn !== undefined) set.issuedOn = next.issuedOn;
        if (next.expiresOn !== undefined) {
          set.expiresOn = next.expiresOn;
          if (next.expiresOn !== doc.expiresOn) set.expiryNotifiedAt = null;
        }
        const row = await updateVersioned(
          tx,
          employeeDocuments,
          docId,
          parsed.expectedVersion,
          set,
        );
        return await this.dto(tx, scope, row);
      });
    } catch (error) {
      throw mapDatesCheck(error);
    }
  }

  /**
   * Removes the file: the kernel document goes first (its `canAttach` needs the row still active), then the row
   * stops being active in the same transaction. Before the kernel is touched the row's pointer must be reciprocal:
   * the document it names must point back at this row as an employee document, so a mismatched pointer can never
   * take another owner's file away. The stored bytes of a clean file stay until the retention run; the unclean
   * versions are deleted after the commit. A stale version rolls both steps back.
   */
  async remove(employeeId: string, docId: string, body: unknown): Promise<EmployeeDocumentDto> {
    const { scope, actor, principal } = this.caller.current();
    const { dto, unclean } = await withTx(this.db, scope, actor, async (tx) => {
      const access = await this.access(tx, scope, principal, employeeId);
      if (!access.mayWrite) throw employeeNotFound();
      const doc = await this.findDoc(tx, scope, employeeId, docId, true);
      if (doc === null || doc.status === 'removed') throw documentNotFound();
      if (doc.visibility === 'hr_only' && !access.restricted) throw documentNotFound();
      const linked = await tx
        .select({ ownerType: documentsTable.ownerType, ownerId: documentsTable.ownerId })
        .from(documentsTable)
        .where(scoped(scope).where(documentsTable, eq(documentsTable.id, doc.documentId)))
        .limit(1);
      if (
        linked[0] === undefined ||
        linked[0].ownerType !== EMPLOYEE_DOCUMENT_OWNER_TYPE ||
        linked[0].ownerId !== doc.id
      ) {
        throw documentNotFound();
      }
      const expectedVersion = parseBody(PeopleVersionBodySchema, body).expectedVersion;

      const removed = await this.documents.removeInTransaction(tx, scope, doc.documentId);
      const row = await updateVersioned(tx, employeeDocuments, docId, expectedVersion, {
        status: 'removed',
        removedAt: new Date(),
        updatedAt: new Date(),
      });
      return { dto: await this.dto(tx, scope, row), unclean: removed };
    });
    await this.documents.cleanupRemoved(unclean);
    return dto;
  }

  /**
   * The tile's count of one employee's shared files, read as the caller. It rechecks in THIS read transaction
   * that the employee row still names the caller's login and has not exited: the tile never trusts an employee
   * id resolved earlier, so a reassigned login or an exit that happened since stops the count at once.
   */
  async countShared(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
  ): Promise<{ total: number; expiringSoon: number; today: string }> {
    const today = kathmanduDateString(new Date());
    const none = { total: 0, expiringSoon: 0, today };
    const principal = currentPrincipal();
    if (principal === undefined) return none;
    const [employee] = await tx
      .select({ userId: employees.userId, status: employees.status })
      .from(employees)
      .where(scoped(scope).where(employees, eq(employees.id, employeeId)))
      .limit(1);
    if (
      employee === undefined ||
      employee.userId === null ||
      employee.userId !== principal.userId ||
      employee.status === 'exited'
    ) {
      return none;
    }

    const t = employeeDocuments;
    const shared = and(
      eq(t.employeeId, employeeId),
      eq(t.status, 'active'),
      eq(t.visibility, 'shared_with_employee'),
    );
    const [total] = await tx.select({ n: count() }).from(t).where(scoped(scope).where(t, shared));
    const [soon] = await tx
      .select({ n: count() })
      .from(t)
      .where(
        scoped(scope).where(
          t,
          and(
            shared,
            isNotNull(t.expiresOn),
            sql`${t.expiresOn} <= (${today}::date + ${EMPLOYEE_DOCUMENT_EXPIRY_NOTICE_DAYS}::int)`,
          ),
        ),
      );
    return { total: total?.n ?? 0, expiringSoon: soon?.n ?? 0, today };
  }

  /**
   * The employee row and the caller's authority on it. A missing row, or one the caller may neither read nor
   * write, is a 404: the record is invisible rather than refused.
   */
  private async access(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    employeeId: string,
  ): Promise<EmployeeAccess> {
    const row = await this.employees.findRow(tx, scope, employeeId, false);
    if (row === null) throw employeeNotFound();
    const ref = employeeResource(row);
    const mayRead = can(principal, 'employee.document.read', ref).allowed;
    const mayWrite = can(principal, 'employee.document.write', ref).allowed;
    if (!mayRead && !mayWrite) throw employeeNotFound();
    return {
      mayRead,
      mayWrite,
      restricted: can(principal, 'employee.document.restricted.read', ref).allowed,
    };
  }

  /** The newest version per kernel document, so a row shows its file name, size and scan state. */
  private async latestVersions(
    tx: DbTransaction,
    scope: TxScope,
    documentIds: readonly string[],
  ): Promise<Map<string, LatestVersion>> {
    const latest = new Map<string, LatestVersion>();
    if (documentIds.length === 0) return latest;
    const v = documentVersions;
    const rows = await tx
      .select({
        id: v.id,
        documentId: v.documentId,
        filename: v.filename,
        sizeBytes: v.sizeBytes,
        status: v.status,
        version: v.version,
      })
      .from(v)
      .where(scoped(scope).where(v, inArray(v.documentId, [...documentIds])))
      .orderBy(asc(v.documentId), desc(v.version));
    for (const row of rows) {
      if (latest.has(row.documentId)) continue;
      latest.set(row.documentId, {
        id: row.id,
        filename: row.filename,
        sizeBytes: row.sizeBytes,
        status: row.status,
      });
    }
    return latest;
  }

  /** The stored type's name for the DTO; an unknown id reads as an empty name, never as a second failure. */
  private async typeName(tx: DbTransaction, scope: TxScope, docTypeId: string): Promise<string> {
    const t = employeeDocumentTypes;
    const [row] = await tx
      .select({ name: t.name })
      .from(t)
      .where(scoped(scope).where(t, eq(t.id, docTypeId)))
      .limit(1);
    return row?.name ?? '';
  }

  /** One row of this employee, optionally locked for the rest of the mutation. */
  private async findDoc(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    docId: string,
    lock: boolean,
  ): Promise<EmployeeDocumentRow | null> {
    const t = employeeDocuments;
    const query = tx
      .select()
      .from(t)
      .where(scoped(scope).where(t, and(eq(t.id, docId), eq(t.employeeId, employeeId))));
    const [row] = lock ? await query.for('update') : await query;
    return row ?? null;
  }

  /** The type a write will store: an unknown id is a 404, a retired one a 409. */
  private async loadType(
    tx: DbTransaction,
    scope: TxScope,
    docTypeId: string,
  ): Promise<EmployeeDocumentTypeRow> {
    const t = employeeDocumentTypes;
    const [row] = await tx
      .select()
      .from(t)
      .where(scoped(scope).where(t, eq(t.id, docTypeId)))
      .limit(1);
    if (row === undefined) throw typeNotFound();
    if (row.status === 'retired') throw typeRetired();
    return row;
  }

  /** The DTO of one row: its type's name and its newest kernel version. */
  private async dto(
    tx: DbTransaction,
    scope: TxScope,
    row: EmployeeDocumentRow,
  ): Promise<EmployeeDocumentDto> {
    const latest = await this.latestVersions(tx, scope, [row.documentId]);
    return toDocumentDto(
      row,
      await this.typeName(tx, scope, row.docTypeId),
      latest.get(row.documentId) ?? null,
    );
  }
}
