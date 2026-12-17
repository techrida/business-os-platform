import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  HANDOVER_CHECKLIST_ITEMS,
  type RoleKey,
  type HandoverChecklistEntry,
} from '@bos/contracts';
import { createStaffUser } from '@bos/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { RoleCache } from '../../../platform/authz/role-cache';
import { systemActor, withTx } from '../../../platform/db/tx';
import type { GeneratedFile } from '../../../platform/documents/documents.service';
import type { NotifyService } from '../../../platform/notify/notify.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { ContractsService } from '../contracts.service';
import { CONTRACT_VERSION_OWNER_TYPE } from '../contract-document.policy';
import { InAppESign } from '../esign/in-app-esign';
import { SignatureRequestsService } from '../esign/signature-requests.service';
import { HandoversService } from '../../projects/handovers.service';
import { ProjectsLifecycleService } from '../../projects/projects-lifecycle.service';
import { LedgerService } from '../../ledger/ledger.service';
import { SalesOrdersService } from '../../sales-orders/sales-orders.service';
import {
  CONTRACT_LINKS_NOW as NOW,
  CONTRACT_LINKS_PDF as PDF,
  createContractLinksHarness,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const h = createContractLinksHarness({ storagePrefix: 'bos-c17-flow-', now: NOW });
const {
  acceptedQuotation,
  approvedVersion: approvedContract,
  contractStatus,
  projectContract,
  staffPrincipal,
  staffActor,
} = h;

let db: typeof h.db;
let pool: typeof h.pool;
let ownerPool: typeof h.ownerPool;
let fixture: typeof h.fixture;
let scope: typeof h.scope;
let audit: typeof h.audit;
let settings: typeof h.settings;
let documents: typeof h.documents;
let salesOrders: SalesOrdersService;
let signatureRequests: SignatureRequestsService;
let links: typeof h.links;
let handovers: HandoversService;
let projectCallerState: { userId: string; role: RoleKey };
let projectManagerUserId: string;

beforeAll(async () => {
  await h.setup();
  db = h.db;
  pool = h.pool;
  ownerPool = h.ownerPool;
  fixture = h.fixture;
  scope = h.scope;
  audit = h.audit;
  settings = h.settings;
  documents = h.documents;
  links = h.links;

  const accountant = staffPrincipal(fixture.ownerUserId, 'accountant');
  const accountantActor = staffActor(fixture.ownerUserId);
  const orderCaller = {
    current: () => ({ scope, actor: accountantActor, principal: accountant }),
  };
  salesOrders = new SalesOrdersService(
    db,
    settings,
    new NumberingService(),
    audit,
    new LedgerService(),
    orderCaller,
    () => NOW,
  );

  const contractPrincipal = staffPrincipal(fixture.ownerUserId, 'management');
  const contractActor = staffActor(fixture.ownerUserId);
  const contractCaller = {
    current: () => ({ scope, actor: contractActor, principal: contractPrincipal }),
  };
  const contracts = new ContractsService(
    db,
    contractCaller,
    audit,
    new InAppESign(audit),
    () => NOW,
  );
  signatureRequests = new SignatureRequestsService(
    db,
    contractCaller,
    contracts,
    new InAppESign(audit),
    audit,
    h.notify as unknown as NotifyService,
    documents,
    {} as RoleCache,
    links,
    () => NOW,
  );

  const ownerIdentity = await ownerPool.query<{ idp_org_id: string }>(
    'SELECT idp_org_id FROM app.users WHERE id = $1',
    [fixture.ownerUserId],
  );
  const idpOrgId = ownerIdentity.rows[0]?.idp_org_id;
  if (idpOrgId === undefined) throw new Error('expected the fixture staff identity organization');
  const pmo = await createStaffUser(ownerPool, {
    ...scope,
    idpOrgId,
    roleKeys: ['pmo'],
  });
  const projectManager = await createStaffUser(ownerPool, {
    ...scope,
    idpOrgId,
    roleKeys: ['operations_head'],
  });
  projectManagerUserId = projectManager.userId;
  projectCallerState = { userId: pmo.userId, role: 'pmo' };
  const projectCaller = {
    current: () => ({
      scope,
      actor: staffActor(projectCallerState.userId),
      principal: staffPrincipal(projectCallerState.userId, projectCallerState.role),
    }),
  };
  const lifecycle = new ProjectsLifecycleService(
    db,
    audit,
    new NumberingService(),
    projectCaller,
    h.notify as unknown as NotifyService,
    () => NOW,
  );
  handovers = new HandoversService(
    db,
    audit,
    projectCaller,
    lifecycle,
    h.notify as unknown as NotifyService,
    () => NOW,
  );
}, 120_000);

afterAll(async () => {
  await h.teardown();
});

describe('C17 contract wiring flow', () => {
  it('F1 takes a contract-policy deal from portal acceptance to project with no uploaded file', async () => {
    await withTx(db, scope, systemActor('c17-flow-policy'), (tx) =>
      settings.set(tx, 'sales.evidence_policy', 'contract'),
    );
    const accepted = await acceptedQuotation();
    const contract = await approvedContract(accepted);
    const file: GeneratedFile = {
      filename: `signed-${contract.versionId}.pdf`,
      declaredMime: 'application/pdf',
      bytes: PDF,
    };
    const renderActor = systemActor('contract-render-c17-flow');
    const created = await withTx(db, scope, renderActor, (tx) =>
      documents.createGenerated(
        tx,
        { ownerType: CONTRACT_VERSION_OWNER_TYPE, ownerId: contract.versionId },
        file,
      ),
    );
    await documents.receiveGenerated(created, file, { scope, actor: renderActor });

    await signatureRequests.recordSignedCopy(
      contract.contractId,
      contract.versionId,
      {
        documentId: created.documentId,
        signedOn: '2026-11-10',
        signerNames: 'Ram Thapa',
        expectedVersion: 1,
      },
      `c17-flow-signed-copy-${randomUUID()}`,
    );
    const evidenceBeforeConfirm = await evidenceFor(accepted.orderId);
    expect(evidenceBeforeConfirm).toEqual([
      { evidence_kind: 'contract', document_id: created.documentId },
    ]);

    const confirmed = await salesOrders.confirmFromQuotation(
      { quotationVersionId: accepted.versionId, evidenceDocumentIds: [] },
      `c17-flow-confirm-${randomUUID()}`,
    );
    expect(confirmed.order.status).toBe('confirmed');
    expect(await evidenceFor(accepted.orderId)).toEqual(evidenceBeforeConfirm);

    const draft = await handovers.create({ salesOrderId: accepted.orderId });
    const saved = await handovers.save(draft.id, {
      expectedVersion: draft.version,
      checklist: fullChecklist([created.documentId]),
      proposedProjectManagerUserId: projectManagerUserId,
    });
    const submitted = await handovers.submit(draft.id, { expectedVersion: saved.version });
    projectCallerState = { userId: projectManagerUserId, role: 'operations_head' };
    const acceptedHandover = await handovers.decide(
      draft.id,
      { decision: 'accept', expectedVersion: submitted.version },
      `c17-flow-handover-${randomUUID()}`,
    );

    expect(acceptedHandover.status).toBe('accepted');
    expect(await contractStatus(contract.contractId)).toBe('active');
    const projectId = await projectForHandover(draft.id);
    expect(projectId).not.toBeNull();
    expect(await projectContract(projectId!)).toBe(contract.contractId);
    expect(await evidenceFor(accepted.orderId)).toEqual(evidenceBeforeConfirm);
  });
});

function fullChecklist(commercialDocuments: string[]): HandoverChecklistEntry[] {
  return HANDOVER_CHECKLIST_ITEMS.map((item) => ({
    item,
    content: item === 'scope' ? 'Deliver the approved project scope' : `C17 handover ${item}`,
    documentIds: item === 'commercial_terms' ? commercialDocuments : [],
  }));
}

async function evidenceFor(
  orderId: string,
): Promise<{ evidence_kind: string; document_id: string }[]> {
  const result = await pool.query<{ evidence_kind: string; document_id: string }>(
    'SELECT evidence_kind, document_id FROM app.sales_order_evidence WHERE sales_order_id = $1 ORDER BY evidence_kind',
    [orderId],
  );
  return result.rows;
}

async function projectForHandover(handoverId: string): Promise<string | null> {
  const result = await pool.query<{ project_id: string }>(
    'SELECT project_id FROM app.project_handovers WHERE id = $1',
    [handoverId],
  );
  return result.rows[0]?.project_id ?? null;
}
