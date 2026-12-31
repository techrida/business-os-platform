// Gap-free document numbers such as MEMO-2082/83-00001. Serves the finance NFR "no gaps in a numbered series".
//
// Why not a Postgres SEQUENCE: nextval() is deliberately outside transactions. A rolled-back transaction
// has already consumed its number and nobody gets it back, so the series would show holes. An auditor asks
// "where is invoice 17?" and the honest answer would be "a request failed once".
//
// Instead each (tenant, organization, series, fiscal year) has one counter row in app.number_series, and
// next() runs `UPDATE ... SET next_value = next_value + 1` inside the caller's business transaction. That
// UPDATE takes a row lock that is held until COMMIT or ROLLBACK:
//   - a concurrent caller waits on the lock, so two documents can never receive the same number;
//   - on ROLLBACK the increment is undone with the rest of the transaction, so the number is handed out again.
// The cost is that two documents of the same series cannot be created at the exact same moment. That is
// what "gap-free" means, and the lock lasts only as long as one business transaction.
import {
  formatNumberPattern,
  matchNumberPattern,
  numberPatternPrefix,
  parseNumberPattern,
} from '@bos/contracts';
import { fiscalYearOf } from '@bos/locale';
import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { Db, DbTransaction } from '../db/db.module';

type Queryable = Db | DbTransaction;

async function scopeOf(q: Queryable): Promise<{ tenantId: string; organizationId: string }> {
  const scope = await q.execute<{ tenant_id: string | null; organization_id: string | null }>(
    sql`SELECT current_setting('bos.tenant_id', true) AS tenant_id,
               current_setting('bos.organization_id', true) AS organization_id`,
  );
  const tenantId = scope.rows[0]?.tenant_id;
  const organizationId = scope.rows[0]?.organization_id;
  // Unset gives NULL; a setting that was set and then reverted at COMMIT gives ''.
  if (!tenantId || !organizationId) {
    throw new Error(
      'NumberingService needs a transaction opened with withTx: bos.tenant_id and bos.organization_id are not set',
    );
  }
  return { tenantId, organizationId };
}

@Injectable()
export class NumberingService {
  /**
   * Takes the next number of `seriesKey` for the fiscal year that contains `at`, e.g. `MEMO-2082/83-00001`.
   * A thin wrapper over `issue` for callers that only need the formatted string.
   */
  async next(tx: DbTransaction, seriesKey: string, at: Date): Promise<string> {
    return (await this.issue(tx, seriesKey, at)).number;
  }

  /**
   * Like `next`, but also returns the raw counter and the fiscal year, so a caller that stores them in
   * their own columns (an invoice's `seq`, a report grouped by fiscal year) never parses the string back.
   * Scope comes from the transaction (set by withTx), never from the request: the worker has no request.
   * The number is only real once `tx` commits; if it rolls back, the next call returns the same number.
   */
  async issue(
    tx: DbTransaction,
    seriesKey: string,
    at: Date,
  ): Promise<{ number: string; seq: number; fiscalYear: string }> {
    const { tenantId, organizationId } = await scopeOf(tx);

    const fy = fiscalYearOf(at);

    // First use of a series in a fiscal year creates its counter row. DO NOTHING (not DO UPDATE) so that a
    // caller who loses the race does not touch, and so does not lock, the winner's row here.
    await tx.execute(sql`
      INSERT INTO app.number_series (tenant_id, organization_id, key, fiscal_year, prefix)
      VALUES (${tenantId}, ${organizationId}, ${seriesKey}, ${fy}, ${seriesKey})
      ON CONFLICT (tenant_id, organization_id, key, fiscal_year) DO NOTHING`);

    // The row lock is taken here and kept until the caller's transaction ends.
    const result = await tx.execute<{ n: string; prefix: string; pad: number }>(sql`
      UPDATE app.number_series
         SET next_value = next_value + 1
       WHERE tenant_id = ${tenantId}
         AND organization_id = ${organizationId}
         AND key = ${seriesKey}
         AND fiscal_year = ${fy}
      RETURNING next_value - 1 AS n, prefix, pad`);
    const row = result.rows[0];
    if (!row) {
      throw new Error(`number series ${seriesKey} ${fy} vanished between insert and update`);
    }
    // bigint comes back from pg as a string; document counters stay far below 2^53.
    const seq = Number(row.n);
    return {
      number: `${row.prefix}-${fy}-${String(row.n).padStart(row.pad, '0')}`,
      seq,
      fiscalYear: fy,
    };
  }

  /**
   * The next number `pattern` would produce at `at`, read-only and without taking the counter lock or incrementing.
   * A pattern without `{FY}` uses the sentinel fiscal year `ALL`; one with `{FY}` uses the Nepali fiscal year.
   * For the employee series the highest existing employee number matching the pattern in this entity also sets
   * the floor, so an org that already has E-0001..E-0005 (with no counter row yet) previews E-0006.
   */
  async previewPattern(
    q: Queryable,
    seriesKey: string,
    pattern: string,
    at: Date,
    existingMaxSeq = 0,
  ): Promise<string> {
    const parsed = parseNumberPattern(pattern);
    if (parsed === null)
      throw new Error(`NumberingService.previewPattern: invalid pattern ${pattern}`);
    const scope = await scopeOf(q);
    const fy = parsed.usesFiscalYear ? fiscalYearOf(at) : 'ALL';
    const matchFy = parsed.usesFiscalYear ? fy : undefined;
    const result = await q.execute<{ next_value: string }>(sql`
      SELECT next_value FROM app.number_series
       WHERE tenant_id = ${scope.tenantId}
         AND organization_id = ${scope.organizationId}
         AND key = ${seriesKey}
         AND fiscal_year = ${fy}`);
    const counter = result.rows[0] ? Number(result.rows[0].next_value) : 1;
    const existing =
      seriesKey.toUpperCase() === 'EMP'
        ? await this.maxExistingEmployeeSeq(q, scope, pattern, matchFy)
        : 0;
    const nextSeq = Math.max(counter, Math.max(existingMaxSeq, existing) + 1);
    const number = formatNumberPattern(pattern, nextSeq, matchFy);
    if (number === null) {
      throw new Error(`NumberingService.previewPattern: cannot format pattern ${pattern}`);
    }
    return number;
  }

  /**
   * Atomically takes the next number of a pattern-based series inside the caller's transaction. Non-fiscal-year
   * patterns keep one counter under `fiscal_year = 'ALL'`; `{FY}` patterns use the Nepali fiscal year of `at`.
   * For the employee series the highest existing employee number matching the pattern also sets the floor, so the
   * first issued number never collides with numbers entered before the counter existed.
   */
  async issuePattern(
    tx: DbTransaction,
    seriesKey: string,
    pattern: string,
    at: Date,
    existingMaxSeq = 0,
  ): Promise<{ number: string; seq: number; fiscalYear: string }> {
    const parsed = parseNumberPattern(pattern);
    if (parsed === null)
      throw new Error(`NumberingService.issuePattern: invalid pattern ${pattern}`);
    const { tenantId, organizationId } = await scopeOf(tx);
    const fy = parsed.usesFiscalYear ? fiscalYearOf(at) : 'ALL';
    const matchFy = parsed.usesFiscalYear ? fy : undefined;
    const prefix = numberPatternPrefix(pattern, matchFy ?? '');
    if (prefix === null) {
      throw new Error(`NumberingService.issuePattern: cannot derive prefix from ${pattern}`);
    }
    const existing =
      seriesKey.toUpperCase() === 'EMP'
        ? await this.maxExistingEmployeeSeq(tx, { tenantId, organizationId }, pattern, matchFy)
        : 0;
    const minimumNext = Math.max(existingMaxSeq, existing) + 1;

    await tx.execute(sql`
      INSERT INTO app.number_series (tenant_id, organization_id, key, fiscal_year, prefix, pad)
      VALUES (${tenantId}, ${organizationId}, ${seriesKey}, ${fy}, ${prefix}, ${parsed.seqPad})
      ON CONFLICT (tenant_id, organization_id, key, fiscal_year) DO NOTHING`);

    // One statement takes the row lock: GREATEST raises the floor when existing numbers are ahead of the counter.
    const result = await tx.execute<{ n: string }>(sql`
      UPDATE app.number_series
         SET next_value = GREATEST(next_value, ${minimumNext}::bigint) + 1,
             prefix = ${prefix},
             pad = ${parsed.seqPad}
       WHERE tenant_id = ${tenantId}
         AND organization_id = ${organizationId}
         AND key = ${seriesKey}
         AND fiscal_year = ${fy}
      RETURNING next_value - 1 AS n`);
    const row = result.rows[0];
    if (!row) {
      throw new Error(`number series ${seriesKey} ${fy} vanished between insert and update`);
    }
    const seq = Number(row.n);
    const number = formatNumberPattern(pattern, seq, matchFy);
    if (number === null) {
      throw new Error(`NumberingService.issuePattern: cannot format pattern ${pattern} at ${seq}`);
    }
    return { number, seq, fiscalYear: fy };
  }

  private async maxExistingEmployeeSeq(
    q: Queryable,
    scope: { tenantId: string; organizationId: string },
    pattern: string,
    fiscalYear: string | undefined,
  ): Promise<number> {
    const prefix = numberPatternPrefix(pattern, fiscalYear ?? '');
    const result =
      prefix !== null && prefix !== ''
        ? await q.execute<{ employee_no: string }>(sql`
            SELECT employee_no FROM app.employees
             WHERE tenant_id = ${scope.tenantId}
               AND organization_id = ${scope.organizationId}
               AND employee_no LIKE ${prefix + '%'}`)
        : await q.execute<{ employee_no: string }>(sql`
            SELECT employee_no FROM app.employees
             WHERE tenant_id = ${scope.tenantId}
               AND organization_id = ${scope.organizationId}`);
    let max = 0;
    for (const row of result.rows) {
      const seq = matchNumberPattern(pattern, row.employee_no, fiscalYear);
      if (seq !== null && seq > max) max = seq;
    }
    return max;
  }

  /**
   * Advances a pattern series so the next number is at least `seq + 1` after a caller supplied a matching number
   * at or above the current counter. Creates the counter row when there is none yet (with the pattern's prefix/pad).
   * A no-op when the current counter is already higher.
   */
  async advancePatternFloor(
    tx: DbTransaction,
    seriesKey: string,
    pattern: string,
    at: Date,
    seq: number,
  ): Promise<void> {
    const parsed = parseNumberPattern(pattern);
    if (parsed === null)
      throw new Error(`NumberingService.advancePatternFloor: invalid pattern ${pattern}`);
    if (!Number.isSafeInteger(seq) || seq < 1) return;
    const { tenantId, organizationId } = await scopeOf(tx);
    const fy = parsed.usesFiscalYear ? fiscalYearOf(at) : 'ALL';
    const prefix = numberPatternPrefix(pattern, parsed.usesFiscalYear ? fy : '');
    if (prefix === null) return;
    await tx.execute(sql`
      INSERT INTO app.number_series (tenant_id, organization_id, key, fiscal_year, prefix, pad, next_value)
      VALUES (${tenantId}, ${organizationId}, ${seriesKey}, ${fy}, ${prefix}, ${parsed.seqPad}, ${seq + 1})
      ON CONFLICT (tenant_id, organization_id, key, fiscal_year) DO UPDATE
         SET next_value = GREATEST(app.number_series.next_value, EXCLUDED.next_value),
             prefix = EXCLUDED.prefix,
             pad = EXCLUDED.pad`);
  }
}
