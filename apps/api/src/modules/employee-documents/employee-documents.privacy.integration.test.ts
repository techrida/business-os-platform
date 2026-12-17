// Who sees an employee document (P7 unit H07, test M1): the two "Who sees what" rows
// (plan parts/design-people.md:448-449) run through the People privacy matrix helper. Each viewer is a real staff
// user of the entity with the role the helper maps it to; the probe is the REAL owner policy answering the kernel
// inside that viewer's request, so a row is "sees" only when the document could be opened for it. The manager
// viewer is assigned as the employee's active functional manager (H04) and still sees no employee documents.
// Real: migrations, bos_app row-level security, staff users and role rows, the owner policy. Faked: nothing.
// Run: pnpm --filter @bos/api exec vitest run src/modules/employee-documents/employee-documents.privacy.integration.test.ts
import 'reflect-metadata';

import { employeeManagerAssignments } from '@bos/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import { systemActor, withTx } from '../../platform/db/tx';
import {
  definePrivacyRows,
  PRIVACY_VIEWER_ROLES,
  PRIVACY_VIEWERS,
  runPrivacyMatrix,
  type PrivacyOutcome,
  type PrivacyViewer,
  type PrivacyWorld,
} from '../../test/people-privacy-matrix';
import {
  addEmployeeDocument,
  addEmployeeRow,
  addStaffUser,
  closeEmployeeDocumentsWorld,
  createEmployeeDocumentsWorld,
  type EmployeeDocumentsWorld,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

interface DocumentPrivacyWorld extends PrivacyWorld {
  harness: EmployeeDocumentsWorld;
  sharedDocumentId: string;
  hrOnlyDocumentId: string;
}

let world: DocumentPrivacyWorld | undefined;

beforeAll(async () => {
  const harness = await createEmployeeDocumentsWorld(drizzle);
  const userIds = {} as Record<PrivacyViewer, string>;
  for (const viewer of PRIVACY_VIEWERS) {
    userIds[viewer] = await addStaffUser(harness, [PRIVACY_VIEWER_ROLES[viewer]]);
  }
  // One employee whose login is the "self" viewer's, with one file of each visibility class, plus a manager (H04).
  const employeeId = await addEmployeeRow(harness, {
    userId: userIds.self,
    legalName: 'Anita Break',
  });
  const managerEmployeeId = await addEmployeeRow(harness, {
    userId: userIds.manager,
    legalName: 'Manny Jer',
  });
  await withTx(harness.db, harness.scope, systemActor('test'), async (tx) => {
    await tx.insert(employeeManagerAssignments).values({
      tenantId: harness.scope.tenantId,
      organizationId: harness.scope.organizationId,
      employeeId,
      managerEmployeeId,
      kind: 'functional',
      effectiveFrom: '2020-01-01',
      createdBy: userIds.hr,
    });
  });
  const shared = await addEmployeeDocument(harness, {
    employeeId,
    visibility: 'shared_with_employee',
  });
  const hrOnly = await addEmployeeDocument(harness, {
    employeeId,
    visibility: 'hr_only',
    docTypeId: harness.types.medical,
  });
  world = {
    scope: harness.scope,
    userIds,
    harness,
    sharedDocumentId: shared.id,
    hrOnlyDocumentId: hrOnly.id,
  };
});

afterAll(async () => {
  await closeEmployeeDocumentsWorld(world?.harness);
});

/**
 * The kernel's own read check for one document: a ref means the viewer could open the file, null means 404. The
 * policy reads the caller from the request store, so every probe runs inside that viewer's request.
 */
function probeDocument(
  pick: (w: DocumentPrivacyWorld) => string,
): (
  w: DocumentPrivacyWorld,
  viewer: PrivacyViewer,
  principal: Principal,
) => Promise<PrivacyOutcome> {
  return async (w, _viewer, principal) => {
    const ref = await w.harness.inRequest(principal, () =>
      w.harness.policy.resource(w.scope, pick(w)),
    );
    return ref === null ? 'hidden' : 'sees';
  };
}

const ROWS = definePrivacyRows<DocumentPrivacyWorld>([
  {
    data: 'Employee documents, shared_with_employee',
    expect: {
      self: 'sees',
      manager: 'hidden',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    probe: probeDocument((w) => w.sharedDocumentId),
  },
  {
    data: 'Employee documents, hr_only',
    expect: {
      self: 'hidden',
      manager: 'hidden',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    probe: probeDocument((w) => w.hrOnlyDocumentId),
  },
]);

runPrivacyMatrix(
  'employee documents',
  () => {
    if (world === undefined) throw new Error('the employee document privacy world was not built');
    return world;
  },
  ROWS,
);
