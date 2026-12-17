// Attendance file imports (P7 unit H17, section 8g): preview a device export without storing a punch, then commit
// the new punches to the append-only raw log, queue the unreadable lines as import errors and requeue the affected
// Kathmandu days. A preview expires after 7 days (import-expiry.sweeper); a commit is idempotent per key and a batch
// that is no longer `previewed` is never committed twice. Every read and write runs inside withTx with the explicit
// tenant and entity scope; the raw log is written only through this service.
import {
  ATTENDANCE_IMPORT_PREVIEW_LIMIT,
  type AttendanceImportBatchDetailDto,
  type AttendanceImportBatchDto,
  type AttendanceImportErrorDto,
  type ListAttendanceImportsQuery,
  type PeopleVersionBodySchema,
  type PreviewAttendanceImportQuery,
  type ResolveImportErrorBody,
} from '@bos/contracts';
import {
  attendanceDeviceUsers,
  attendanceDevices,
  attendanceImportBatches,
  attendanceImportErrors,
  rawAttendanceLogs,
  scoped,
  users,
  type AttendanceImportRowsJson,
} from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, desc, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../platform/db/idempotency';
import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { enqueueAttendanceRecalc } from '../employees/attendance-recalc';
import { ATTENDANCE_CLOCK, type AttendanceClock, systemClock } from './attendance.clock';
import { AttendanceCaller } from './attendance.caller';
import { punchPayloadHash, rowsDigest, sha256Hex } from './imports.rules';
import {
  AttendanceFileUnreadableError,
  type AttendanceSource,
  type ParsedFile,
} from './sources/attendance-source';
import { FILE_PARSERS } from './sources/file-parsers';

/** The version body commit and discard accept (the shared People shape). */
type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

/** One chunk of a multi-row insert; large enough for a 20 000-line file in a handful of statements. */
const CHUNK = 1000;

interface BatchJoinRow {
  batch: typeof attendanceImportBatches.$inferSelect;
  deviceName: string;
  importedByName: string | null;
  importedByEmail: string | null;
}

const importNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Import not found' });

function requireGrant(
  principal: Principal,
  permission: 'attendance.import' | 'attendance.raw.read',
  scope: TxScope,
) {
  const decision = can(principal, permission, {
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
  });
  if (!decision.allowed) {
    throw new ForbiddenException({
      code: 'forbidden',
      message: 'Forbidden',
      reason: decision.reason,
    });
  }
}

function requireImportGrants(principal: Principal, scope: TxScope): void {
  requireGrant(principal, 'attendance.import', scope);
  requireGrant(principal, 'attendance.raw.read', scope);
}

const toBatchDto = (row: BatchJoinRow): AttendanceImportBatchDto => {
  const batch = row.batch;
  return {
    id: batch.id,
    deviceId: batch.deviceId,
    source: batch.source,
    fileName: batch.fileName,
    fileSha256: batch.fileSha256,
    format: batch.format,
    status: batch.status,
    rowsTotal: batch.rowsTotal,
    rowsNew: batch.rowsNew,
    rowsDuplicate: batch.rowsDuplicate,
    rowsInvalid: batch.rowsInvalid,
    rowsDigest: batch.rowsDigest,
    punchMin: batch.punchMin?.toISOString() ?? null,
    punchMax: batch.punchMax?.toISOString() ?? null,
    importedBy: batch.importedBy,
    committedAt: batch.committedAt?.toISOString() ?? null,
    version: batch.version,
    createdAt: batch.createdAt.toISOString(),
    updatedAt: batch.updatedAt.toISOString(),
    deviceName: row.deviceName,
    importedByName: row.importedByName ?? row.importedByEmail ?? 'Unknown user',
  };
};

const toErrorDto = (row: typeof attendanceImportErrors.$inferSelect): AttendanceImportErrorDto => ({
  id: row.id,
  batchId: row.batchId,
  lineNo: row.lineNo,
  rawLine: row.rawLine,
  errorCode: row.errorCode,
  status: row.status,
  resolvedBy: row.resolvedBy,
  resolvedAt: row.resolvedAt?.toISOString() ?? null,
  resolutionNote: row.resolutionNote,
  version: row.version,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/** Splits a list into insert-sized chunks; an empty list yields no chunk. */
function chunked<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

/** A mapping is in force on a Kathmandu day when its inclusive date range covers it. */
function inForce(mapping: typeof attendanceDeviceUsers.$inferSelect, day: string): boolean {
  return (
    mapping.effectiveFrom <= day && (mapping.effectiveTo === null || mapping.effectiveTo >= day)
  );
}

/** Parses the file, answering 422 for a file no parser can read. */
function parseAttendanceFile(
  source: AttendanceSource,
  bytes: Buffer,
  device: { serialNo: string },
  now: Date,
): ParsedFile {
  try {
    return source.parse(bytes, device, now);
  } catch (error) {
    if (error instanceof AttendanceFileUnreadableError) {
      throw new UnprocessableEntityException({
        code: 'import_file_unreadable',
        message: error.message,
      });
    }
    throw error;
  }
}

@Injectable()
export class AttendanceImportsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AttendanceCaller,
    private readonly audit: AuditService,
    @Optional() @Inject(ATTENDANCE_CLOCK) private readonly clock: AttendanceClock = systemClock,
  ) {}

  async preview(
    query: PreviewAttendanceImportQuery,
    bytes: Buffer,
  ): Promise<AttendanceImportBatchDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    requireImportGrants(principal, scope);
    return withTx(this.db, scope, actor, async (tx) => {
      const [device] = await tx
        .select()
        .from(attendanceDevices)
        .where(scoped(scope).where(attendanceDevices, eq(attendanceDevices.id, query.deviceId)));
      if (device === undefined) {
        throw new NotFoundException({ code: 'not_found', message: 'Device not found' });
      }
      if (device.status === 'retired') {
        throw new ConflictException({
          code: 'device_retired',
          message: 'This device is retired. Choose an active device.',
        });
      }

      const source = FILE_PARSERS[query.format];
      const parsed = parseAttendanceFile(
        source,
        bytes,
        { serialNo: device.serialNo },
        this.clock(),
      );

      const hashes = parsed.punches.map((punch) => punchPayloadHash(device.serialNo, punch));
      const stored = await this.storedHashes(tx, scope, hashes);

      const seen = new Set<string>();
      const previewRows: AttendanceImportRowsJson['punches'] = [];
      let rowsNew = 0;
      let rowsDuplicate = 0;
      for (let i = 0; i < parsed.punches.length; i += 1) {
        const punch = parsed.punches[i]!;
        const payloadHash = hashes[i]!;
        const duplicate = stored.has(payloadHash) || seen.has(payloadHash);
        seen.add(payloadHash);
        if (duplicate) rowsDuplicate += 1;
        else rowsNew += 1;
        previewRows.push({
          lineNo: punch.lineNo,
          deviceUserId: punch.deviceUserId,
          punchedAt: punch.punchedAt.toISOString(),
          punchType: punch.punchType,
          verifyMode: punch.verifyMode,
          payloadHash,
          state: duplicate ? 'duplicate' : 'new',
        });
      }

      let punchMin: Date | null = null;
      let punchMax: Date | null = null;
      for (const punch of parsed.punches) {
        if (punchMin === null || punch.punchedAt < punchMin) punchMin = punch.punchedAt;
        if (punchMax === null || punch.punchedAt > punchMax) punchMax = punch.punchedAt;
      }

      const [inserted] = await tx
        .insert(attendanceImportBatches)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          deviceId: device.id,
          source: 'file',
          fileName: query.filename,
          fileSha256: sha256Hex(bytes),
          format: query.format,
          status: 'previewed',
          rowsTotal: parsed.punches.length + parsed.errors.length,
          rowsNew,
          rowsDuplicate,
          rowsInvalid: parsed.errors.length,
          punchMin,
          punchMax,
          rows: { punches: previewRows, errors: parsed.errors },
          importedBy: principal.userId,
        })
        .returning({ id: attendanceImportBatches.id });
      if (inserted === undefined) throw new Error('no import batch was written');

      const loaded = await this.loadBatch(tx, scope, inserted.id, false);
      return {
        ...toBatchDto(loaded),
        previewRows: previewRows.slice(0, ATTENDANCE_IMPORT_PREVIEW_LIMIT),
        previewErrors: parsed.errors.slice(0, ATTENDANCE_IMPORT_PREVIEW_LIMIT),
        openErrors: 0,
      };
    });
  }

  async commit(
    id: string,
    body: PeopleVersionBody,
    idempotencyKey: string,
  ): Promise<AttendanceImportBatchDto> {
    const { scope, actor, principal } = this.caller.current();
    requireImportGrants(principal, scope);
    return withTx(this.db, scope, actor, async (tx) => {
      const result = await withIdempotency(
        tx,
        {
          command: 'attendance.import.commit',
          key: idempotencyKey,
          body: { id, expectedVersion: body.expectedVersion },
        },
        async (inner) => ({
          status: 200,
          response: await this.commitOnce(inner, scope, id, body.expectedVersion),
        }),
      );
      return result.response;
    });
  }

  async discard(id: string, body: PeopleVersionBody): Promise<AttendanceImportBatchDto> {
    const { scope, actor, principal } = this.caller.current();
    requireImportGrants(principal, scope);
    return withTx(this.db, scope, actor, async (tx) => {
      const loaded = await this.loadBatch(tx, scope, id, true);
      if (loaded.batch.status !== 'previewed') {
        throw new ConflictException({
          code: 'import_not_previewed',
          message: 'This import is no longer waiting to be committed.',
        });
      }
      await updateVersioned(tx, attendanceImportBatches, id, body.expectedVersion, {
        status: 'discarded',
        rows: null,
        updatedAt: new Date(),
      });
      return toBatchDto(await this.loadBatch(tx, scope, id, false));
    });
  }

  async list(
    query: ListAttendanceImportsQuery,
  ): Promise<{ items: AttendanceImportBatchDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    requireGrant(principal, 'attendance.raw.read', scope);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const filter = this.listFilter(query);
        const rows = await this.batchSelect(tx, scope, filter)
          .orderBy(desc(attendanceImportBatches.createdAt), desc(attendanceImportBatches.id))
          .limit(query.limit)
          .offset(query.offset);
        const [counted] = await tx
          .select({ total: sql<number>`count(*)::int` })
          .from(attendanceImportBatches)
          .where(scoped(scope).where(attendanceImportBatches, filter));
        return { items: rows.map(toBatchDto), total: counted?.total ?? 0 };
      },
      READ_ONLY,
    );
  }

  async get(id: string): Promise<AttendanceImportBatchDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    requireGrant(principal, 'attendance.raw.read', scope);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const loaded = await this.loadBatch(tx, scope, id, false);
        const openErrors = await this.countOpenErrors(tx, scope, id);
        const rows = loaded.batch.rows;
        return {
          ...toBatchDto(loaded),
          previewRows: rows?.punches.slice(0, ATTENDANCE_IMPORT_PREVIEW_LIMIT) ?? [],
          previewErrors: rows?.errors.slice(0, ATTENDANCE_IMPORT_PREVIEW_LIMIT) ?? [],
          openErrors,
        };
      },
      READ_ONLY,
    );
  }

  async listErrors(batchId: string): Promise<AttendanceImportErrorDto[]> {
    const { scope, actor, principal } = this.caller.current();
    requireGrant(principal, 'attendance.raw.read', scope);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        await this.loadBatch(tx, scope, batchId, false);
        const rows = await tx
          .select()
          .from(attendanceImportErrors)
          .where(
            scoped(scope).where(
              attendanceImportErrors,
              eq(attendanceImportErrors.batchId, batchId),
            ),
          )
          .orderBy(attendanceImportErrors.lineNo);
        return rows.map(toErrorDto);
      },
      READ_ONLY,
    );
  }

  async handleError(
    errorId: string,
    body: ResolveImportErrorBody,
    outcome: 'resolved' | 'ignored',
  ): Promise<AttendanceImportErrorDto> {
    const { scope, actor, principal } = this.caller.current();
    requireImportGrants(principal, scope);
    return withTx(this.db, scope, actor, async (tx) => {
      const [existing] = await tx
        .select()
        .from(attendanceImportErrors)
        .where(scoped(scope).where(attendanceImportErrors, eq(attendanceImportErrors.id, errorId)));
      if (existing === undefined) {
        throw new NotFoundException({ code: 'not_found', message: 'Import error not found' });
      }
      if (existing.status !== 'open') {
        throw new ConflictException({
          code: 'conflict',
          message: 'This error was already handled.',
        });
      }
      const updated = await updateVersioned(
        tx,
        attendanceImportErrors,
        errorId,
        body.expectedVersion,
        {
          status: outcome,
          resolvedBy: principal.userId,
          resolvedAt: new Date(),
          resolutionNote: body.note,
          updatedAt: new Date(),
        },
      );
      return toErrorDto(updated);
    });
  }

  // ----------------------------------------------------------------------------------------------- internals

  /** The hashes of the punches already in the raw log, read in chunks so a 20 000-line file stays under the limit. */
  private async storedHashes(
    tx: DbTransaction,
    scope: TxScope,
    hashes: readonly string[],
  ): Promise<Set<string>> {
    const stored = new Set<string>();
    for (const chunk of chunked([...new Set(hashes)], CHUNK)) {
      const rows = await tx
        .select({ payloadHash: rawAttendanceLogs.payloadHash })
        .from(rawAttendanceLogs)
        .where(
          scoped(scope).where(rawAttendanceLogs, inArray(rawAttendanceLogs.payloadHash, chunk)),
        );
      for (const row of rows) stored.add(row.payloadHash);
    }
    return stored;
  }

  private listFilter(query: ListAttendanceImportsQuery): SQL | undefined {
    const conditions: SQL[] = [];
    if (query.status !== undefined && query.status.length > 0) {
      conditions.push(inArray(attendanceImportBatches.status, query.status));
    }
    if (query.deviceId !== undefined) {
      conditions.push(eq(attendanceImportBatches.deviceId, query.deviceId));
    }
    return conditions.length === 0 ? undefined : and(...conditions);
  }

  private batchSelect(tx: DbTransaction, scope: TxScope, extra?: SQL) {
    return tx
      .select({
        batch: attendanceImportBatches,
        deviceName: attendanceDevices.name,
        importedByName: users.displayName,
        importedByEmail: users.email,
      })
      .from(attendanceImportBatches)
      .innerJoin(
        attendanceDevices,
        and(
          eq(attendanceDevices.tenantId, attendanceImportBatches.tenantId),
          eq(attendanceDevices.organizationId, attendanceImportBatches.organizationId),
          eq(attendanceDevices.id, attendanceImportBatches.deviceId),
        ),
      )
      .leftJoin(
        users,
        and(
          eq(users.tenantId, attendanceImportBatches.tenantId),
          eq(users.id, attendanceImportBatches.importedBy),
        ),
      )
      .where(scoped(scope).where(attendanceImportBatches, extra));
  }

  /**
   * The batch with its device and importer names. A lock takes the batch row in its own single-table select: drizzle's
   * table-scoped lock target renders a schema-qualified name Postgres refuses
   * (`src/platform/db/no-locking-of.test.ts`), and locking the joined read would hit the nullable users side. The
   * joined read then runs in the same transaction under the held row lock.
   */
  private async loadBatch(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    lock: boolean,
  ): Promise<BatchJoinRow> {
    if (lock) {
      const [locked] = await tx
        .select({ id: attendanceImportBatches.id })
        .from(attendanceImportBatches)
        .where(scoped(scope).where(attendanceImportBatches, eq(attendanceImportBatches.id, id)))
        .for('update');
      if (locked === undefined) throw importNotFound();
    }
    const [row] = await this.batchSelect(tx, scope, eq(attendanceImportBatches.id, id)).limit(1);
    if (row === undefined) throw importNotFound();
    return row;
  }

  private async countOpenErrors(
    tx: DbTransaction,
    scope: TxScope,
    batchId: string,
  ): Promise<number> {
    const [counted] = await tx
      .select({ total: sql<number>`count(*)::int` })
      .from(attendanceImportErrors)
      .where(
        scoped(scope).where(
          attendanceImportErrors,
          and(
            eq(attendanceImportErrors.batchId, batchId),
            eq(attendanceImportErrors.status, 'open'),
          ),
        ),
      );
    return counted?.total ?? 0;
  }

  private async commitOnce(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    expectedVersion: number,
  ): Promise<AttendanceImportBatchDto> {
    const loaded = await this.loadBatch(tx, scope, id, true);
    const batch = loaded.batch;
    if (batch.status !== 'previewed') {
      throw new ConflictException({
        code: 'import_not_previewed',
        message: 'This import is no longer waiting to be committed.',
      });
    }
    if (batch.version !== expectedVersion) {
      throw new ConflictException(
        'This record was changed by someone else; reload it and try again',
      );
    }

    const rows = batch.rows;
    if (rows === null) throw new Error('a previewed batch has no rows');
    const now = this.clock();

    const inserted = await this.insertNewPunches(tx, scope, batch.deviceId, id, rows);
    await this.insertErrors(tx, scope, id, rows);

    const updated = await updateVersioned(tx, attendanceImportBatches, id, expectedVersion, {
      status: 'committed',
      committedAt: now,
      rows: null,
      rowsNew: inserted.length,
      rowsDuplicate: rows.punches.length - inserted.length,
      rowsDigest: rowsDigest(inserted.map((row) => row.payloadHash)),
      updatedAt: now,
    });

    await tx
      .update(attendanceDevices)
      .set({ lastImportAt: now })
      .where(scoped(scope).where(attendanceDevices, eq(attendanceDevices.id, batch.deviceId)));

    await this.requeue(tx, scope, batch.deviceId, inserted);

    await this.audit.record(tx, {
      action: 'attendance.import.committed',
      entityType: 'attendance_import_batches',
      entityId: id,
      meta: {
        rowsNew: updated.rowsNew,
        rowsDuplicate: updated.rowsDuplicate,
        rowsInvalid: updated.rowsInvalid,
      },
    });

    return toBatchDto(await this.loadBatch(tx, scope, id, false));
  }

  /**
   * Inserts the preview rows still marked `new`, deduplicating against the hash unique index: a punch another commit
   * stored after this preview comes back as no row, so the real new count and digest come from the RETURNING list.
   */
  private async insertNewPunches(
    tx: DbTransaction,
    scope: TxScope,
    deviceId: string,
    batchId: string,
    rows: AttendanceImportRowsJson,
  ): Promise<{ payloadHash: string; punchedAt: Date; deviceUserId: string }[]> {
    const values = rows.punches
      .filter((punch) => punch.state === 'new')
      .map((punch) => ({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        deviceId,
        deviceUserId: punch.deviceUserId,
        punchedAt: new Date(punch.punchedAt),
        punchType: punch.punchType,
        verifyMode: punch.verifyMode,
        batchId,
        payloadHash: punch.payloadHash,
      }));
    const inserted: { payloadHash: string; punchedAt: Date; deviceUserId: string }[] = [];
    for (const chunk of chunked(values, CHUNK)) {
      const returned = await tx
        .insert(rawAttendanceLogs)
        .values(chunk)
        .onConflictDoNothing({
          target: [
            rawAttendanceLogs.tenantId,
            rawAttendanceLogs.organizationId,
            rawAttendanceLogs.payloadHash,
          ],
        })
        .returning({
          payloadHash: rawAttendanceLogs.payloadHash,
          punchedAt: rawAttendanceLogs.punchedAt,
          deviceUserId: rawAttendanceLogs.deviceUserId,
        });
      inserted.push(...returned);
    }
    return inserted;
  }

  private async insertErrors(
    tx: DbTransaction,
    scope: TxScope,
    batchId: string,
    rows: AttendanceImportRowsJson,
  ): Promise<void> {
    const values = rows.errors.map((error) => ({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      batchId,
      lineNo: error.lineNo,
      rawLine: error.rawLine,
      errorCode: error.errorCode,
    }));
    for (const chunk of chunked(values, CHUNK)) {
      await tx.insert(attendanceImportErrors).values(chunk);
    }
  }

  /**
   * Queues every inserted punch whose device user id has a mapping in force on its Kathmandu day: the device's own
   * mapping first, the all-devices mapping otherwise. An unmapped punch queues nothing (it is listed as unmapped).
   */
  private async requeue(
    tx: DbTransaction,
    scope: TxScope,
    deviceId: string,
    inserted: readonly { punchedAt: Date; deviceUserId: string }[],
  ): Promise<void> {
    if (inserted.length === 0) return;
    const mappings = await tx
      .select()
      .from(attendanceDeviceUsers)
      .where(
        scoped(scope).where(
          attendanceDeviceUsers,
          and(
            inArray(attendanceDeviceUsers.deviceUserId, [
              ...new Set(inserted.map((row) => row.deviceUserId)),
            ]),
            or(
              eq(attendanceDeviceUsers.deviceId, deviceId),
              isNull(attendanceDeviceUsers.deviceId),
            ),
          ),
        ),
      );

    // One bucket per device user id, split by the device's own mapping and the all-devices (NULL) one, so each punch
    // scans only its own candidates. The exclusion constraint allows at most one mapping in force per key and day, so
    // the first match is the only match and no ordering is needed.
    const buckets = new Map<string, { own: typeof mappings; all: typeof mappings }>();
    for (const mapping of mappings) {
      const key = mapping.deviceUserId;
      let bucket = buckets.get(key);
      if (bucket === undefined) {
        bucket = { own: [], all: [] };
        buckets.set(key, bucket);
      }
      if (mapping.deviceId === null) bucket.all.push(mapping);
      else bucket.own.push(mapping);
    }

    const queued = new Map<string, { employeeId: string; workDate: string }>();
    for (const punch of inserted) {
      const day = kathmanduDateString(punch.punchedAt);
      const bucket = buckets.get(punch.deviceUserId);
      if (bucket === undefined) continue;
      const chosen =
        bucket.own.find((mapping) => inForce(mapping, day)) ??
        bucket.all.find((mapping) => inForce(mapping, day));
      if (chosen === undefined) continue;
      queued.set(`${chosen.employeeId}|${day}`, {
        employeeId: chosen.employeeId,
        workDate: day,
      });
    }
    for (const rows of chunked([...queued.values()], CHUNK)) {
      await enqueueAttendanceRecalc(tx, scope, rows, 'import');
    }
  }
}
