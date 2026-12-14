import { randomUUID } from 'node:crypto';

import { PERMISSIONS, type Permission, type Scope } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity, documents, documentVersions } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { readableDocuments } from './context';

const scope: TxScope = { tenantId: '', organizationId: '' };
let staffIdpOrgId = '';
let viewerId = '';
let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let countingDb: Db;
const statements: string[] = [];

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
  db = drizzle({ client: appPool });
  countingDb = drizzle({
    client: appPool,
    logger: { logQuery: (query: string) => statements.push(query) },
  });

  const tenant = await createTenantWithEntity(ownerPool);
  Object.assign(scope, {
    tenantId: tenant.tenantId,
    organizationId: tenant.organizationId,
  });
  staffIdpOrgId = tenant.idpOrgId;
  viewerId = (
    await createStaffUser(ownerPool, {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      idpOrgId: staffIdpOrgId,
      roleKeys: ['founder'],
    })
  ).userId;
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('readableDocuments (X-C02)', () => {
  it('reads five files of one record in one statement', async () => {
    const ownerRecordId = randomUUID();
    const documentIds: string[] = [];
    const latestVersionIds: string[] = [];
    await withTx(db, scope, systemActor('test-seed'), async (tx) => {
      for (let i = 1; i <= 7; i++) {
        const [document] = await tx
          .insert(documents)
          .values({ ...scope, ownerType: 'xc02_owner', ownerId: ownerRecordId })
          .returning({ id: documents.id });
        documentIds.push(document!.id);
        if (i === 7) continue;
        for (let version = 1; version <= 2; version++) {
          const versionId = randomUUID();
          if (i <= 5 && version === 2) latestVersionIds.push(versionId);
          await tx.insert(documentVersions).values({
            ...scope,
            id: versionId,
            documentId: document!.id,
            version,
            filename: `v${version}-${i}.pdf`,
            declaredMime: 'application/pdf',
            detectedMime: 'application/pdf',
            sizeBytes: 10,
            storageKey: `${scope.tenantId}/${versionId}`,
            status: i === 6 && version === 2 ? 'quarantined' : 'clean',
            uploadedBy: viewerId,
          });
        }
      }
    });

    const viewer: Principal = {
      userId: viewerId,
      zitadelUserId: `z-${viewerId}`,
      ...scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: staffIdpOrgId,
      roles: ['founder'],
      departmentId: null,
      status: 'active',
      grants: new Map<Permission, Scope>(PERMISSIONS.map((permission) => [permission, 'all'])),
    };
    const resource = vi.fn(() =>
      Promise.resolve({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        ownerUserId: viewerId,
      }),
    );
    const owner = { ownerType: 'xc02_owner', resource };

    statements.length = 0;
    const out = await readableDocuments(
      countingDb,
      scope,
      viewer,
      [...documentIds, documentIds[0]!],
      [owner],
    );

    expect(out.map((document) => document.documentId)).toEqual(documentIds.slice(0, 5));
    expect(out.map((document) => [document.versionId, document.filename])).toEqual(
      latestVersionIds.map((versionId, i) => [versionId, `v2-${i + 1}.pdf`]),
    );
    expect(out.filter((document) => document.documentId === documentIds[0])).toHaveLength(1);
    expect(out.map((document) => document.documentId)).not.toContain(documentIds[5]);
    expect(out.map((document) => document.documentId)).not.toContain(documentIds[6]);
    expect(resource).toHaveBeenCalledTimes(1);
    expect(statements).toHaveLength(1);
  });
});
