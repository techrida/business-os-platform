import { randomUUID } from 'node:crypto';

import { drizzle } from 'drizzle-orm/node-postgres';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { glAccountRoles, journals, postingExceptions, scoped } from '@bos/db';
import { systemActor, withTx } from '../../../platform/db/tx';
import { createLoaderHarness, type LoaderHarness, type World } from '../loaders/test/harness';
import { bootBooks } from './test/books-harness';

let h: LoaderHarness;

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
});

afterAll(async () => {
  await h?.stop();
});

async function addException(w: World, eventId: string, generation: number, code = 'NO_RULE') {
  const [row] = await withTx(h.db, w.scope, systemActor('exception-test'), (tx) =>
    tx
      .insert(postingExceptions)
      .values({
        ...w.scope,
        postingEventId: eventId,
        generation,
        code: code as 'NO_RULE',
        detail: { eventType: 'invoice_issued', roleKey: 'ar_control' },
      })
      .returning(),
  );
  if (!row) throw new Error('test exception was not created');
  return row;
}

describe('Posting exceptions', () => {
  it('X1 lists open exceptions from only the current generation with words', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 2, booksStartDate: '2026-01-01' });
    const invoice = await h.issueInvoice(w, {
      issueDate: '2026-08-20',
      lines: [{ supplyKind: 'service', taxable: '1.00', vat: '0.13' }],
    });
    await addException(w, invoice.eventId, 1);
    await addException(w, invoice.eventId, 2);
    const { exceptions } = await bootBooks(h, w);
    const result = await exceptions.list({ limit: 25, offset: 0 });
    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({
      generation: 2,
      reasonText: 'No posting rule for invoice_issued.',
    });
  });

  it('X2 retry posts once the missing role account is restored', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-01-01' });
    const invoice = await h.issueInvoice(w, {
      issueDate: '2026-08-20',
      lines: [{ supplyKind: 'service', taxable: '1.00', vat: '0.13' }],
    });
    const [role] = await withTx(h.db, w.scope, systemActor('exception-test'), (tx) =>
      tx
        .select()
        .from(glAccountRoles)
        .where(
          and(scoped(w.scope).where(glAccountRoles), eq(glAccountRoles.roleKey, 'ar_control')),
        ),
    );
    if (!role) throw new Error('accounts receivable role was not seeded');
    const exception = await addException(w, invoice.eventId, 1, 'NO_ACCOUNT');
    const { exceptions } = await bootBooks(h, w);
    const result = await exceptions.retry(
      exception.id,
      { expectedVersion: exception.attempts },
      `retry-${randomUUID()}`,
    );
    expect(result.status).toBe('resolved');
    const postedJournals = await withTx(h.db, w.scope, systemActor('exception-test'), (tx) =>
      tx
        .select()
        .from(journals)
        .where(and(scoped(w.scope).where(journals), eq(journals.postingEventId, invoice.eventId))),
    );
    expect(postedJournals).toHaveLength(1);
  });

  it('X3 ignore needs a reason, counts as covered and records the audit action', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-01-01' });
    const invoice = await h.issueInvoice(w, {
      issueDate: '2026-08-20',
      lines: [{ supplyKind: 'service', taxable: '1.00', vat: '0.13' }],
    });
    const exception = await addException(w, invoice.eventId, 1);
    const { exceptions } = await bootBooks(h, w);
    const result = await exceptions.ignore(
      exception.id,
      { expectedVersion: exception.attempts, reason: 'Approved by Finance' },
      `ignore-${randomUUID()}`,
    );
    expect(result).toMatchObject({
      status: 'ignored_with_reason',
      resolvedBy: w.user.id,
      reason: 'Approved by Finance',
    });
    const tieOuts = await h.tieOuts(w, '2026-08-20');
    expect(tieOuts.find((row) => row.key === 'T1')).toMatchObject({ left: '1.00', right: '1.00' });
    const audit = await h.ownerPool.query(
      `SELECT 1 FROM audit.audit_events WHERE tenant_id = $1 AND organization_id = $2 AND action = 'gl.exception.ignored' AND entity_id = $3`,
      [w.scope.tenantId, w.scope.organizationId, exception.id],
    );
    expect(audit.rowCount).toBe(1);
  });

  it('X4 refuses a stale version and a closed exception', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w, { generation: 1, booksStartDate: '2026-01-01' });
    const invoice = await h.issueInvoice(w, {
      issueDate: '2026-08-20',
      lines: [{ supplyKind: 'service', taxable: '1.00', vat: '0.13' }],
    });
    const exception = await addException(w, invoice.eventId, 1);
    const { exceptions } = await bootBooks(h, w);
    await expect(
      exceptions.ignore(
        exception.id,
        { expectedVersion: exception.attempts + 1, reason: 'Stale attempt' },
        `stale-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({ response: { code: 'conflict' } });
    await exceptions.ignore(
      exception.id,
      { expectedVersion: exception.attempts, reason: 'Reviewed' },
      `ignore-${randomUUID()}`,
    );
    await expect(
      exceptions.ignore(
        exception.id,
        { expectedVersion: exception.attempts, reason: 'Again' },
        `again-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({ response: { code: 'invalid_transition' } });
  });
});
