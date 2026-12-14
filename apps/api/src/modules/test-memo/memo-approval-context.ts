import type { ApprovalContext } from '@bos/contracts';
import { scoped, testMemos } from '@bos/db';
import { and, eq, isNull } from 'drizzle-orm';

import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { fact, hrefIfVisible } from '../approvals/context';

export async function memoApprovalContext(
  q: Db,
  scope: TxScope,
  request: { documentId: string },
  viewer: Principal,
): Promise<ApprovalContext | null> {
  const [row] = await q
    .select({
      id: testMemos.id,
      number: testMemos.number,
      title: testMemos.title,
      amount: testMemos.amount,
      currency: testMemos.currency,
      status: testMemos.status,
    })
    .from(testMemos)
    .where(
      scoped(scope).where(
        testMemos,
        and(eq(testMemos.id, request.documentId), isNull(testMemos.discardedAt)),
      ),
    );
  if (row === undefined) return null;
  return {
    title: `Memo ${row.number}`,
    fields: [
      ...fact.text('title', 'Subject', row.title),
      ...fact.money('amount', 'Amount', row.amount, row.currency),
      ...fact.status(row.status),
    ],
    documents: [],
    href: await hrefIfVisible(q, viewer, testMemos, 'memo.read', row.id, `/memos/${row.id}`),
  };
}
