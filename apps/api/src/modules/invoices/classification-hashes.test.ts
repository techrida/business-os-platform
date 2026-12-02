import { invoiceLines } from '@bos/db';
import { describe, expect, it } from 'vitest';
import type { DbTransaction } from '../../platform/db/db.module';
import { approvalContentHashOf } from './invoice-approval.service';
import { InvoiceIssueService } from './invoice-issue.service';
import { ENTITY, TENANT, issuedInvoiceRow, lineRow, taxRow } from './invoice-test-rows';

async function hashes(
  header: Parameters<typeof issuedInvoiceRow>[0] = {},
  fields: Parameters<typeof lineRow>[0] = {},
) {
  const invoice = issuedInvoiceRow(header);
  const line = lineRow(fields);
  const tx = {
    select: () => ({
      from: (table: unknown) => ({
        where: () => (table === invoiceLines ? { orderBy: () => [line] } : [taxRow()]),
      }),
    }),
  } as unknown as DbTransaction;
  const scope = { tenantId: TENANT, organizationId: ENTITY };
  const approval = await approvalContentHashOf(tx, scope, invoice);
  const issue = await InvoiceIssueService.prototype.contentHashOf(
    tx,
    scope,
    invoice,
    { number: invoice.number!, issueDate: invoice.issueDate! },
    {
      sellerSnapshot: { legalName: 'Seller', address: 'Kathmandu', panVatNo: null },
      buyerSnapshot: { legalName: 'Buyer', address: 'Kathmandu', panVatNo: null },
    },
  );
  return [approval.toString('hex'), issue.toString('hex')];
}

describe('invoice classification hashes', () => {
  it('preserves legacy approval and issue bytes and covers a typed line in each hash', async () => {
    const legacy = await hashes();
    expect(legacy).toEqual([
      'be1cd9bc17e538a9f69441f681d9337a159967264cda1ea840ef5aa2b4bb8cda',
      'e6531612d65df18e5632229303cd0aae2f7762f0b1cdef64592e4d7dee353890',
    ]);
    const baseline = await hashes(
      { supplyType: 'goods' },
      { supplyKind: 'goods', hsCode: '8471', hsDescription: 'Computer' },
    );
    for (const [header, line] of [
      [{ supplyType: 'mixed' }, { supplyKind: 'goods', hsCode: '8471', hsDescription: 'Computer' }],
      [
        { supplyType: 'goods' },
        { supplyKind: 'service', hsCode: '8471', hsDescription: 'Computer' },
      ],
      [{ supplyType: 'goods' }, { supplyKind: 'goods', hsCode: '8472', hsDescription: 'Computer' }],
      [{ supplyType: 'goods' }, { supplyKind: 'goods', hsCode: '8471', hsDescription: 'Laptop' }],
    ] as const) {
      const changed = await hashes(header, line);
      expect(changed[0]).not.toEqual(baseline[0]);
      expect(changed[1]).not.toEqual(baseline[1]);
    }
  });
});
