// The documents tile (P7 unit H07, Y1): shared files of the caller's own employee, counted in the request.
// Needs Docker. Run:
// pnpm --filter @bos/api exec vitest run src/modules/employee-documents/employee-documents.my-work.integration.test.ts
import 'reflect-metadata';

import { employeeDocuments, scoped } from '@bos/db';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import { systemActor, withTx } from '../../platform/db/tx';
import { EmployeesCaller } from '../employees/employees.caller';
import { EmployeesService } from '../employees/employees.service';
import { ReportingLineService } from '../employees/structure/reporting-line.service';
import { StructureReadService } from '../employees/structure/structure-read.service';
import { EmployeeDocumentsCaller } from './employee-documents.caller';
import { EmployeeDocumentsService } from './employee-documents.service';
import { EmployeeDocumentsTileProvider } from './employee-documents.my-work';
import {
  addEmployeeDocument,
  closeEmployeeDocumentsWorld,
  createEmployeeDocumentsWorld,
  type EmployeeDocumentsWorld,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: EmployeeDocumentsWorld;
let tile: EmployeeDocumentsTileProvider;

beforeAll(async () => {
  world = await createEmployeeDocumentsWorld(drizzle);
  const employeesCaller = new EmployeesCaller();
  const employees = new EmployeesService(
    world.db,
    employeesCaller,
    new AuditService(world.db),
    new StructureReadService(world.db, employeesCaller, new ReportingLineService()),
  );
  const caller = new EmployeeDocumentsCaller();
  const service = new EmployeeDocumentsService(
    world.db,
    caller,
    employees,
    world.documents,
    world.policy,
  );
  tile = new EmployeeDocumentsTileProvider(world.db, caller, service);
});

afterAll(async () => {
  await closeEmployeeDocumentsWorld(world);
});

describe('the documents tile', () => {
  it('counts the caller’s shared documents and hides an HR-only file', async () => {
    const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    const expiring = await addEmployeeDocument(world);
    await withTx(world.db, world.scope, systemActor('test'), async (tx) => {
      await tx
        .update(employeeDocuments)
        .set({ expiresOn: soon })
        .where(scoped(world.scope).where(employeeDocuments, eq(employeeDocuments.id, expiring.id)));
    });
    await addEmployeeDocument(world);
    await addEmployeeDocument(world, {
      visibility: 'hr_only',
      docTypeId: world.types.medical,
    });

    const summary = await world.inRequest(world.principals.self, () =>
      tile.summaryFor(world.principals.self, world.employees.selfEmployeeId),
    );
    expect(summary).toMatchObject({
      key: 'documents',
      title: 'My documents',
      headline: '2 documents',
      lines: ['1 expiring within 30 days'],
      links: [{ label: 'Open my documents', href: '/me/documents' }],
    });
    await expect(
      world.inRequest(world.principals.self, () => tile.summaryFor(world.principals.self, null)),
    ).resolves.toBeNull();
  });
});
