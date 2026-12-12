// Integration test of the employee document types on a real Postgres (P7 unit H07, tests T1 to T3): the six defaults
// appear once, a first custom row still gets them, an active name is taken case-insensitively, saving confirms a row,
// and a foreign entity is refused before its body is validated. Real: migrations, bos_app queries (row-level
// security), withTx, updateVersioned and the service. Faked: none.
// Run: pnpm --filter @bos/api exec vitest run src/modules/employee-documents/employee-document-types.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { EmployeeDocumentTypesService } from './employee-document-types.service';
import { DEFAULT_EMPLOYEE_DOCUMENT_TYPES } from './employee-documents.rules';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let service: EmployeeDocumentTypesService;

const actor = systemActor('test');

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });
  service = new EmployeeDocumentTypesService(db);
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

/** A fresh tenant and its default entity, so each test starts with no document types. */
async function newScope(): Promise<TxScope> {
  const tenant = await createTenantWithEntity(appPool);
  return { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
}

/** A second legal entity of the same tenant: the foreign entity a caller must not reach. */
async function secondEntity(tenantId: string): Promise<TxScope> {
  const id = randomUUID();
  await withTx(db, { tenantId, organizationId: id }, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
          VALUES (${id}, ${tenantId}, ${id}, ${`E-${id}`}, ${`E-${id}`}, ${`E-${id}`}, false)`,
    );
  });
  return { tenantId, organizationId: id };
}

/** The status and `code` of a refused call. */
async function refusal(
  run: () => Promise<unknown>,
): Promise<{ status: number | undefined; code: string | undefined }> {
  try {
    await run();
  } catch (error) {
    const e = error as { getStatus?: () => number; getResponse?: () => { code?: string } };
    return { status: e.getStatus?.(), code: e.getResponse?.().code };
  }
  throw new Error('expected a refusal');
}

describe('employee document types', () => {
  it('T1 ensureDefaultDocumentTypes adds the six types once', async () => {
    const scope = await newScope();
    await withTx(db, scope, actor, (tx) => service.ensureDefaultDocumentTypes(tx, scope));
    await withTx(db, scope, actor, (tx) => service.ensureDefaultDocumentTypes(tx, scope));

    const types = await service.list(scope, actor);
    expect(types).toHaveLength(DEFAULT_EMPLOYEE_DOCUMENT_TYPES.length);
    expect(types.every((type) => type.isDefault)).toBe(true);
    expect(types.map((type) => type.name).sort()).toEqual(
      DEFAULT_EMPLOYEE_DOCUMENT_TYPES.map((type) => type.name).sort(),
    );
  });

  it('a first custom type still gets the six defaults', async () => {
    const scope = await newScope();
    const created = await service.create(scope, actor, {
      name: 'Laptop receipt',
      defaultVisibility: 'hr_only',
      tracksExpiry: false,
      retentionClass: 'employment_file',
    });
    expect(created).toMatchObject({ name: 'Laptop receipt', isDefault: false, version: 1 });

    const types = await service.list(scope, actor);
    expect(types).toHaveLength(DEFAULT_EMPLOYEE_DOCUMENT_TYPES.length + 1);
    expect(types.filter((type) => type.isDefault)).toHaveLength(
      DEFAULT_EMPLOYEE_DOCUMENT_TYPES.length,
    );
  });

  it('T2 an active name is taken once, case-insensitively', async () => {
    const scope = await newScope();
    await withTx(db, scope, actor, (tx) => service.ensureDefaultDocumentTypes(tx, scope));

    expect(
      await refusal(() =>
        service.create(scope, actor, {
          name: 'Contract',
          defaultVisibility: 'hr_only',
          tracksExpiry: false,
          retentionClass: 'employment_file',
        }),
      ),
    ).toEqual({ status: 409, code: 'document_type_name_taken' });
    // The same name in another case is the same active name.
    expect(
      await refusal(() =>
        service.create(scope, actor, {
          name: 'CONTRACT',
          defaultVisibility: 'hr_only',
          tracksExpiry: false,
          retentionClass: 'employment_file',
        }),
      ),
    ).toEqual({ status: 409, code: 'document_type_name_taken' });

    const contract = (await service.list(scope, actor)).find((type) => type.name === 'Contract');
    expect(contract).toBeDefined();
    await service.update(scope, actor, contract!.id, {
      expectedVersion: 1,
      type: { status: 'retired' },
    });

    // Only an active name is taken: the retired row frees its name, in any case.
    const recreated = await service.create(scope, actor, {
      name: 'contract',
      defaultVisibility: 'hr_only',
      tracksExpiry: false,
      retentionClass: 'employment_file',
    });
    expect(recreated).toMatchObject({ name: 'contract', status: 'active', isDefault: false });
  });

  it('T3 saving a type confirms it', async () => {
    const scope = await newScope();
    await withTx(db, scope, actor, (tx) => service.ensureDefaultDocumentTypes(tx, scope));
    const contract = (await service.list(scope, actor)).find((type) => type.name === 'Contract');
    expect(contract).toMatchObject({ isDefault: true, version: 1 });

    const saved = await service.update(scope, actor, contract!.id, {
      expectedVersion: 1,
      type: { tracksExpiry: false },
    });
    expect(saved).toMatchObject({ tracksExpiry: false, isDefault: false, version: 2 });

    expect(
      await refusal(() =>
        service.update(scope, actor, contract!.id, {
          expectedVersion: 1,
          type: { tracksExpiry: true },
        }),
      ),
    ).toEqual({ status: 409, code: undefined });
  });

  it('a foreign entity is refused before the body is validated', async () => {
    const own = await newScope();
    const foreign = await secondEntity(own.tenantId);
    await withTx(db, own, actor, (tx) => service.ensureDefaultDocumentTypes(tx, own));
    const contract = (await service.list(own, actor)).find((type) => type.name === 'Contract');

    // The foreign entity sees none of this entity's types.
    expect(await service.list(foreign, actor)).toEqual([]);

    // A valid id with an invalid body is a 404, not a 400, so the foreign entity cannot probe the record.
    expect(
      await refusal(() =>
        service.update(foreign, actor, contract!.id, {
          expectedVersion: 1,
          type: { name: 'Foreign rename', bogus: true },
        }),
      ),
    ).toEqual({ status: 404, code: 'not_found' });
    expect(
      await refusal(() =>
        service.update(foreign, actor, contract!.id, {
          expectedVersion: 1,
          type: { name: 'Foreign rename' },
        }),
      ),
    ).toEqual({ status: 404, code: 'not_found' });

    // Positive control: the owning entity updates the same row.
    const renamed = await service.update(own, actor, contract!.id, {
      expectedVersion: 1,
      type: { name: 'Employment contract' },
    });
    expect(renamed).toMatchObject({ name: 'Employment contract', version: 2 });
  });
});
