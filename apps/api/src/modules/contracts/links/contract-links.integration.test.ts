import 'reflect-metadata';

import { createHash, randomUUID } from 'node:crypto';

import { kathmanduDateString } from '@bos/locale';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { addDays } from '../../quotations/expiry/quotation-expiry.sweeper';
import { ProjectsLifecycleService } from '../../projects/projects-lifecycle.service';
import {
  CONTRACT_LINKS_NOW as NOW,
  CONTRACT_LINKS_PDF as PDF,
  createContractLinksHarness,
  firstRow as first,
  type SignedVersion,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const h = createContractLinksHarness({
  storagePrefix: 'bos-contract-links-',
  now: NOW,
  withNdaTemplate: true,
});
const {
  acceptedQuotation,
  signedVersion,
  signedNdaVersion,
  auditCount,
  contractStatus,
  contractSalesOrder,
  evidenceCount,
  contractProject,
  projectContract,
} = h;

let db: typeof h.db;
let pool: typeof h.pool;
let fixture: typeof h.fixture;
let scope: typeof h.scope;
let links: typeof h.links;
let lifecycle: ProjectsLifecycleService;
let contractSequence = 1;

beforeAll(async () => {
  await h.setup();
  db = h.db;
  pool = h.pool;
  fixture = h.fixture;
  scope = h.scope;
  links = h.links;
  lifecycle = new ProjectsLifecycleService(
    db,
    h.audit,
    new NumberingService(),
    {} as never,
    h.notify as never,
  );
});

afterAll(async () => {
  await h.teardown();
});

describe('ContractLinksService on a real database', () => {
  it('files the signed copy on the live order once', async () => {
    const accepted = await acceptedQuotation();
    const signed = await signedVersion(accepted, { via: 'upload' });
    const input = {
      contractId: signed.contractId,
      versionId: signed.versionId,
      documentId: signed.documentId,
      signedVia: 'upload' as const,
      requestId: null,
    };

    await expect(onVersionSigned(input)).resolves.toEqual({ evidenceFiled: true });
    await expect(onVersionSigned(input)).resolves.toEqual({ evidenceFiled: false });

    const evidence = await pool.query<{
      evidence_kind: string;
      document_id: string;
      created_by: string | null;
    }>(
      'SELECT evidence_kind, document_id, created_by FROM app.sales_order_evidence WHERE sales_order_id = $1',
      [accepted.orderId],
    );
    expect(evidence.rows).toEqual([
      { evidence_kind: 'contract', document_id: signed.documentId, created_by: null },
    ]);
    const contract = await pool.query<{ sales_order_id: string | null }>(
      'SELECT sales_order_id FROM app.contracts WHERE id = $1',
      [signed.contractId],
    );
    expect(first(contract.rows).sales_order_id).toBe(accepted.orderId);
    expect(await auditCount(signed.contractId, 'contract.evidence_filed')).toBe(1);
  });

  it('starts the contract by its dates', async () => {
    const today = kathmanduDateString(new Date());
    const [noDatesWorld, futureWorld, endedWorld] = await Promise.all([
      acceptedQuotation(),
      acceptedQuotation(),
      acceptedQuotation(),
    ]);
    const [noDates, future, ended] = await Promise.all([
      signedVersion(noDatesWorld, { via: 'upload' }),
      signedVersion(futureWorld, { via: 'in_app', effectiveFrom: addDays(today, 10) }),
      signedVersion(endedWorld, { via: 'upload', effectiveTo: addDays(today, -1) }),
    ]);

    await onVersionSigned({ ...signedInput(noDates), signedVia: 'upload' });
    await onVersionSigned({ ...signedInput(future), signedVia: 'in_app' });
    await onVersionSigned({ ...signedInput(ended), signedVia: 'upload' });

    expect(await contractStatus(noDates.contractId)).toBe('active');
    expect(await contractStatus(future.contractId)).toBe('draft');
    expect(await contractStatus(ended.contractId)).toBe('expired');
    expect(await auditCount(noDates.contractId, 'contract.activated')).toBe(1);
    expect(await auditCount(future.contractId, 'contract.activated')).toBe(0);
    expect(await auditCount(ended.contractId, 'contract.expired')).toBe(1);
  });

  it('files nothing without a live order or a quotation', async () => {
    const accepted = await acceptedQuotation();
    const signed = await signedVersion(accepted, { via: 'upload' });
    await withTx(db, scope, systemActor('c17-test-seed'), (tx) =>
      tx.execute(sql`
        UPDATE app.sales_orders
           SET status = 'cancelled', cancelled_at = ${NOW}, cancel_reason = 'C17 test', version = version + 1
         WHERE id = ${accepted.orderId}::uuid
      `),
    );

    await expect(onVersionSigned({ ...signedInput(signed), signedVia: 'upload' })).resolves.toEqual(
      {
        evidenceFiled: false,
      },
    );
    expect(await evidenceCount(accepted.orderId)).toBe(0);
    expect(await contractSalesOrder(signed.contractId)).toBeNull();

    const nda = await signedNdaVersion();
    await expect(onVersionSigned({ ...signedInput(nda), signedVia: 'upload' })).resolves.toEqual({
      evidenceFiled: false,
    });
    expect(await contractSalesOrder(nda.contractId)).toBeNull();
  });

  it("links the order's project", async () => {
    const accepted = await acceptedQuotation();
    const signed = await signedVersion(accepted, { via: 'upload' });
    await withTx(db, scope, systemActor('c17-test-seed'), (tx) =>
      tx.execute(sql`
        UPDATE app.sales_orders
           SET status = 'confirmed', number = ${`SO-C17-${randomUUID().slice(0, 8)}`}, seq = ${contractSequence++},
               fiscal_year = '2083/84', confirmed_at = ${NOW}, confirmed_by = ${fixture.ownerUserId}::uuid,
               version = version + 1
         WHERE id = ${accepted.orderId}::uuid
      `),
    );
    const actor = systemActor('test');
    const project = await withTx(db, scope, actor, (tx) =>
      lifecycle.createProjectRows(tx, scope, actor, {
        name: 'C17 order project',
        type: 'software',
        origin: 'manual',
        manualReason: 'Integration test fixture',
        customerPartyId: fixture.customerPartyId,
        salesOrderId: accepted.orderId,
        projectManagerUserId: fixture.ownerUserId,
      }),
    );

    await onVersionSigned({ ...signedInput(signed), signedVia: 'upload' });
    await onVersionSigned({ ...signedInput(signed), signedVia: 'upload' });

    expect(await projectContract(project.id)).toBe(signed.contractId);
    expect(await contractProject(signed.contractId)).toBe(project.id);
  });

  it('executedCopyFor answers the signed copy', async () => {
    const accepted = await acceptedQuotation();
    const signed = await signedVersion(accepted, { via: 'upload' });

    await expect(executedCopyFor(accepted.orderId)).resolves.toBeNull();
    await onVersionSigned({ ...signedInput(signed), signedVia: 'upload' });
    const copy = await executedCopyFor(accepted.orderId);
    expect(copy).toEqual({
      contractId: signed.contractId,
      contractNumber: copy?.contractNumber,
      documentId: signed.documentId,
      sha256Hex: createHash('sha256').update(PDF).digest('hex'),
    });
    expect(copy?.contractNumber).toMatch(/^CON-C17-/);
  });
});

function signedInput(signed: SignedVersion) {
  return {
    contractId: signed.contractId,
    versionId: signed.versionId,
    documentId: signed.documentId,
    requestId: null,
  };
}

function onVersionSigned(
  input: ReturnType<typeof signedInput> & { signedVia: 'upload' | 'in_app' },
) {
  const actor = systemActor('contract-signing-test');
  return withTx(db, scope, actor, (tx) => links.onVersionSigned(tx, scope, actor, input));
}

function executedCopyFor(salesOrderId: string) {
  return withTx(db, scope, systemActor('c17-test-read'), (tx) =>
    links.executedCopyFor(tx, scope, salesOrderId),
  );
}
