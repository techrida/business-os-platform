// Job positions per department (P7 unit H03; US-106). A title is unique among the active positions of a department;
// a position is retired, never deleted, and only once nobody holds it now or from a later date.
import type {
  CreatePositionBody,
  ListPositionsQuery,
  PositionDto,
  UpdatePositionBody,
} from '@bos/contracts';
import { departments, employeePositionAssignments, positions, scoped } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, count, eq, gte, ilike, inArray, isNull, lte, or, type SQL } from 'drizzle-orm';

import { DB, type Db } from '../../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../../platform/db/idempotency';
import { withTx, type DbTransaction, type TxOptions, type TxScope } from '../../../platform/db/tx';
import { escapeLike } from '../../../platform/list';
import { EmployeesCaller } from '../employees.caller';
import { mapStructureDbError } from './structure.errors';

const READ_TX: TxOptions = { audit: 'lazy' };

type PositionRow = typeof positions.$inferSelect;

const positionNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Position not found' });

@Injectable()
export class PositionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeesCaller,
  ) {}

  async list(query: ListPositionsQuery): Promise<{ items: PositionDto[]; total: number }> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const conditions: (SQL | undefined)[] = [];
        if (query.q !== undefined)
          conditions.push(ilike(positions.title, `%${escapeLike(query.q)}%`));
        if (query.departmentId !== undefined)
          conditions.push(eq(positions.departmentId, query.departmentId));
        if (query.status !== undefined && query.status.length > 0)
          conditions.push(inArray(positions.status, query.status));
        const where = scoped(scope).where(positions, and(...conditions));

        const [counted] = await tx.select({ total: count() }).from(positions).where(where);
        const rows = await tx
          .select({ position: positions })
          .from(positions)
          .innerJoin(
            departments,
            and(
              eq(departments.tenantId, positions.tenantId),
              eq(departments.organizationId, positions.organizationId),
              eq(departments.id, positions.departmentId),
            ),
          )
          .where(where)
          .orderBy(asc(departments.name), asc(positions.title), asc(positions.id))
          .limit(query.limit)
          .offset(query.offset);

        const today = kathmanduDateString(new Date());
        const items: PositionDto[] = [];
        for (const { position } of rows)
          items.push(await this.toPositionDto(tx, scope, position, today));
        return { items, total: counted?.total ?? 0 };
      },
      READ_TX,
    );
  }

  /** The replay stores only the new id; the DTO is read afresh after withIdempotency (H02's create pattern). */
  async create(body: CreatePositionBody, idempotencyKey: string): Promise<PositionDto> {
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const done = await withIdempotency(
          tx,
          {
            command: 'position.create',
            key: idempotencyKey,
            body: { body, organizationId: scope.organizationId },
          },
          async () => {
            await this.assertDepartmentOpen(tx, scope, body.departmentId);
            const [row] = await tx
              .insert(positions)
              .values({
                tenantId: scope.tenantId,
                organizationId: scope.organizationId,
                title: body.title,
                departmentId: body.departmentId,
                grade: body.grade ?? null,
                status: 'active',
                createdBy: actor.id,
              })
              .returning({ id: positions.id });
            return { status: 201, response: { id: row!.id } };
          },
        );
        const row = await this.findRow(tx, scope, done.response.id, false);
        if (row === null) throw positionNotFound();
        return await this.toPositionDto(tx, scope, row, kathmanduDateString(new Date()));
      });
    } catch (error) {
      mapStructureDbError(error);
    }
  }

  async update(id: string, body: UpdatePositionBody): Promise<PositionDto> {
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const row = await this.findRow(tx, scope, id, true);
        if (row === null) throw positionNotFound();
        const change = body.position;
        if (change.departmentId !== undefined && change.departmentId !== row.departmentId)
          await this.assertDepartmentOpen(tx, scope, change.departmentId);
        const updated = await updateVersioned(tx, positions, id, body.expectedVersion, {
          ...(change.title === undefined ? {} : { title: change.title }),
          ...(change.departmentId === undefined ? {} : { departmentId: change.departmentId }),
          ...(change.grade === undefined ? {} : { grade: change.grade }),
          updatedAt: new Date(),
        });
        return await this.toPositionDto(tx, scope, updated, kathmanduDateString(new Date()));
      });
    } catch (error) {
      mapStructureDbError(error);
    }
  }

  async retire(id: string, expectedVersion: number): Promise<PositionDto> {
    const { scope, actor } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const row = await this.findRow(tx, scope, id, true);
        if (row === null) throw positionNotFound();
        const today = kathmanduDateString(new Date());
        if (row.status === 'retired') return await this.toPositionDto(tx, scope, row, today);

        const a = employeePositionAssignments;
        const [held] = await tx
          .select({ id: a.id })
          .from(a)
          .where(
            scoped(scope).where(
              a,
              and(eq(a.positionId, id), or(isNull(a.effectiveTo), gte(a.effectiveTo, today))),
            ),
          )
          .limit(1);
        if (held)
          throw new ConflictException({
            code: 'position_in_use',
            message: 'People hold this position now or from a later date; end their rows first',
          });

        const now = new Date();
        const updated = await updateVersioned(tx, positions, id, expectedVersion, {
          status: 'retired',
          retiredAt: now,
          updatedAt: now,
        });
        return await this.toPositionDto(tx, scope, updated, today);
      });
    } catch (error) {
      mapStructureDbError(error);
    }
  }

  private async findRow(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    lock: boolean,
  ): Promise<PositionRow | null> {
    const query = tx
      .select()
      .from(positions)
      .where(scoped(scope).where(positions, eq(positions.id, id)));
    const [row] = lock ? await query.for('update') : await query;
    return row ?? null;
  }

  private async assertDepartmentOpen(
    tx: DbTransaction,
    scope: TxScope,
    departmentId: string,
  ): Promise<void> {
    const [dept] = await tx
      .select({ status: departments.status })
      .from(departments)
      .where(scoped(scope).where(departments, eq(departments.id, departmentId)));
    if (!dept) throw new NotFoundException({ code: 'not_found', message: 'Department not found' });
    if (dept.status === 'retired')
      throw new ConflictException({ code: 'conflict', message: 'This department is retired' });
  }

  private async toPositionDto(
    tx: DbTransaction,
    scope: TxScope,
    row: PositionRow,
    today: string,
  ): Promise<PositionDto> {
    const [dept] = await tx
      .select({ name: departments.name })
      .from(departments)
      .where(scoped(scope).where(departments, eq(departments.id, row.departmentId)));
    const a = employeePositionAssignments;
    const [holders] = await tx
      .select({ n: count() })
      .from(a)
      .where(
        scoped(scope).where(
          a,
          and(
            eq(a.positionId, row.id),
            lte(a.effectiveFrom, today),
            or(isNull(a.effectiveTo), gte(a.effectiveTo, today)),
          ),
        ),
      );
    return {
      id: row.id,
      title: row.title,
      departmentId: row.departmentId,
      departmentName: dept?.name ?? '',
      grade: row.grade,
      status: row.status,
      holders: holders?.n ?? 0,
      version: row.version,
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
