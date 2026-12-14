import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { documents, glAccounts, scoped } from '@bos/db';
import { and, inArray } from 'drizzle-orm';
import { systemActor, withTx } from '../../../platform/db/tx';
import { createLoaderHarness, type LoaderHarness, type World } from '../loaders/test/harness';
import { AdviserSignoffDocumentOwnerPolicy } from './adviser-signoff-owner.policy';
import { ADVISER_SIGNOFF_OWNER_TYPE } from './adviser-signoff-owner.policy';
import { bootBooks } from './test/books-harness';

let h: LoaderHarness;

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
});

afterAll(async () => {
  await h?.stop();
});

async function document(w: World, ownerType = ADVISER_SIGNOFF_OWNER_TYPE) {
  const [row] = await withTx(h.db, w.scope, systemActor('signoff-test'), (tx) =>
    tx
      .insert(documents)
      .values({
        ...w.scope,
        ownerType,
        ownerId: w.scope.organizationId,
        createdBy: w.user.id,
      })
      .returning({ id: documents.id }),
  );
  if (!row) throw new Error('sign-off document was not created');
  return row.id;
}

function body(documentId: string, ids: string[], table = 'gl_accounts') {
  return {
    area: 'chart' as const,
    adviserName: 'Asha Accountant',
    firm: 'Himal Audit',
    signedOn: '2026-12-01',
    documentId,
    covers: [{ table, ids }],
  };
}

async function exampleAccounts(w: World): Promise<string[]> {
  return withTx(h.db, w.scope, systemActor('signoff-test'), async (tx) => {
    const rows = await tx
      .insert(glAccounts)
      .values(
        [1, 2, 3].map((n) => ({
          ...w.scope,
          code: `EX-${n}`,
          name: `Example ${n}`,
          type: 'expense' as const,
          normalSide: 'debit' as const,
          effectiveFrom: '2000-01-01',
          isExample: true,
        })),
      )
      .returning({ id: glAccounts.id });
    return rows.map(({ id }) => id);
  });
}

describe('Accountant sign-offs', () => {
  it('S1 recording a sign-off clears is_example on the covered rows', async () => {
    const w = await h.newWorld();
    const ids = await exampleAccounts(w);
    const letter = await document(w);
    const { signoffs } = await bootBooks(h, w);
    const result = await signoffs.record(body(letter, ids.slice(0, 2)), 'record-chart-signoff');
    expect(result).toMatchObject({ area: 'chart', documentId: letter, recordedBy: w.user.id });
    const rows = await withTx(h.db, w.scope, systemActor('signoff-test'), (tx) =>
      tx
        .select({
          id: glAccounts.id,
          isExample: glAccounts.isExample,
          signoffId: glAccounts.signoffId,
        })
        .from(glAccounts)
        .where(and(scoped(w.scope).where(glAccounts), inArray(glAccounts.id, ids)))
        .orderBy(glAccounts.code),
    );
    expect(
      rows
        .filter((row) => ids.slice(0, 2).includes(row.id))
        .every((row) => !row.isExample && row.signoffId === result.id),
    ).toBe(true);
    expect(rows.find((row) => row.id === ids[2])?.isExample).toBe(true);
  });

  it('S2 refuses an unknown table', async () => {
    const w = await h.newWorld();
    const letter = await document(w);
    const { signoffs } = await bootBooks(h, w);
    await expect(
      signoffs.record(body(letter, [w.user.id], 'invoices'), 'unknown-signoff-table'),
    ).rejects.toMatchObject({
      response: { code: 'signoff_table_unknown', details: { table: 'invoices' } },
    });
  });

  it('S3 refuses a document owned by another record type', async () => {
    const w = await h.newWorld();
    const letter = await document(w, 'vendor_bill_intake');
    const ids = await exampleAccounts(w);
    const { signoffs } = await bootBooks(h, w);
    await expect(
      signoffs.record(body(letter, ids.slice(0, 1)), 'wrong-signoff-document'),
    ).rejects.toMatchObject({
      response: { code: 'signoff_document_missing' },
    });
  });

  it('O1 the owner policy accepts only the acting entity', async () => {
    const w = await h.newWorld();
    const policy = new AdviserSignoffDocumentOwnerPolicy();
    expect(await policy.resource(w.scope, w.scope.organizationId)).toEqual({
      tenantId: w.scope.tenantId,
      organizationId: w.scope.organizationId,
      sodUserIds: [],
    });
    expect(await policy.resource(w.scope, w.user.id)).toBeNull();
  });
});
