// Employee document types (P7 unit H07, spec section 8f): the six defaults every entity starts with and the rows HR
// adds, renames or retires. It takes the scope and the actor as arguments (no caller) so the worker can load it.
import {
  UpdateEmployeeDocumentTypeBodySchema,
  type CreateEmployeeDocumentTypeBody,
  type EmployeeDocumentTypeDto,
} from '@bos/contracts';
import { employeeDocumentTypes, scoped } from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { asc, count, eq, sql } from 'drizzle-orm';

import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import {
  READ_ONLY,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../platform/db/tx';
import { DEFAULT_EMPLOYEE_DOCUMENT_TYPES, toTypeDto } from './employee-documents.rules';

const typeNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Document type not found' });

@Injectable()
export class EmployeeDocumentTypesService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Writes the six rows of migration 0410 when the entity has none. Safe to call twice. */
  async ensureDefaultDocumentTypes(tx: DbTransaction, scope: TxScope): Promise<void> {
    const t = employeeDocumentTypes;
    const [row] = await tx.select({ n: count() }).from(t).where(scoped(scope).where(t));
    if ((row?.n ?? 0) > 0) return;
    await tx.insert(t).values(
      DEFAULT_EMPLOYEE_DOCUMENT_TYPES.map((type) => ({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        name: type.name,
        defaultVisibility: type.defaultVisibility,
        tracksExpiry: type.tracksExpiry,
        retentionClass: type.retentionClass,
        isDefault: true,
      })),
    );
  }

  list(scope: TxScope, actor: Actor): Promise<EmployeeDocumentTypeDto[]> {
    const t = employeeDocumentTypes;
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await tx
          .select()
          .from(t)
          .where(scoped(scope).where(t))
          .orderBy(asc(t.status), asc(sql`lower(${t.name})`));
        return rows.map(toTypeDto);
      },
      READ_ONLY,
    );
  }

  async create(
    scope: TxScope,
    actor: Actor,
    body: CreateEmployeeDocumentTypeBody,
  ): Promise<EmployeeDocumentTypeDto> {
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        // Before the first custom row: a non-empty entity would otherwise skip the six defaults forever.
        await this.ensureDefaultDocumentTypes(tx, scope);
        const [row] = await tx
          .insert(employeeDocumentTypes)
          .values({
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            name: body.name,
            defaultVisibility: body.defaultVisibility,
            tracksExpiry: body.tracksExpiry,
            retentionClass: body.retentionClass,
            isDefault: false,
          })
          .returning();
        return toTypeDto(row!);
      });
    } catch (error) {
      throw mapNameTaken(error);
    }
  }

  /**
   * `body` stays unknown until the scoped lookup succeeds: a foreign or unknown id is a 404 before validation, so a
   * foreign entity cannot tell a body error apart from its own record being missing.
   */
  async update(
    scope: TxScope,
    actor: Actor,
    id: string,
    body: unknown,
  ): Promise<EmployeeDocumentTypeDto> {
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const t = employeeDocumentTypes;
        const [existing] = await tx
          .select({ id: t.id })
          .from(t)
          .where(scoped(scope).where(t, eq(t.id, id)));
        if (existing === undefined) throw typeNotFound();
        const parsed = UpdateEmployeeDocumentTypeBodySchema.safeParse(body);
        if (!parsed.success) {
          throw new BadRequestException(
            parsed.error.issues
              .map((issue) =>
                issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message,
              )
              .join('; '),
          );
        }
        const next = parsed.data.type;
        // Saving a row confirms it (names/people/tables.md 9a), even when the save changes nothing else.
        const set: Partial<typeof t.$inferInsert> = { isDefault: false, updatedAt: new Date() };
        if (next.name !== undefined) set.name = next.name;
        if (next.defaultVisibility !== undefined) set.defaultVisibility = next.defaultVisibility;
        if (next.tracksExpiry !== undefined) set.tracksExpiry = next.tracksExpiry;
        if (next.retentionClass !== undefined) set.retentionClass = next.retentionClass;
        if (next.status !== undefined) set.status = next.status;
        const row = await updateVersioned(tx, t, id, parsed.data.expectedVersion, set);
        return toTypeDto(row);
      });
    } catch (error) {
      throw mapNameTaken(error);
    }
  }
}

/** A used active name (any case) is a 409; the transaction is already rolled back. */
function mapNameTaken(error: unknown): unknown {
  const pg = (error as { cause?: { code?: string; constraint?: string } }).cause;
  if (
    pg?.code === '23505' &&
    pg.constraint === 'employee_document_types_tenant_org_active_name_unique'
  ) {
    return new ConflictException({
      code: 'document_type_name_taken',
      message: 'An active document type already has this name',
    });
  }
  return error;
}
