import type { Permission, Scope } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import type { Principal, ResourceRef } from '../../platform/authz/can';
import type { Db } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { readableDocuments } from './context';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const scope: TxScope = { tenantId: id(1), organizationId: id(2) };
const ref: ResourceRef = { ...scope, ownerUserId: id(7) };
const DOC = id(10);

const viewer: Principal = {
  userId: id(3),
  zitadelUserId: 'z-me',
  tenantId: scope.tenantId,
  organizationId: scope.organizationId,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: id(9),
  roles: ['management'],
  departmentId: null,
  status: 'active',
  grants: new Map<Permission, Scope>([['documents.read', 'all']]),
};

/** Answers the first select (the documents) with one row and every later one (the newest version) with a clean one. */
function fakeDb(): Db {
  let calls = 0;
  const version = {
    id: id(11),
    filename: 'plan.pdf',
    detectedMime: 'application/pdf',
    status: 'clean',
    sizeBytes: 10,
    uploadedBy: id(7),
    createdAt: new Date('2026-12-01T00:00:00Z'),
  };
  return {
    select: () => {
      const rows = calls++ === 0 ? [{ id: DOC, ownerType: 'x', ownerId: id(12) }] : [version];
      const chain = {
        from: () => chain,
        where: () => chain,
        orderBy: () => chain,
        limit: () => chain,
        then: (resolve: (r: unknown) => unknown) => Promise.resolve(rows).then(resolve),
      };
      return chain;
    },
  } as unknown as Db;
}

describe('readableDocuments', () => {
  it('readableDocuments leaves out a file a documents grant alone cannot open when the owner is readPermissionOnly', async () => {
    const owner = {
      ownerType: 'x',
      resource: () => Promise.resolve(ref),
      readPermission: 'project.read' as Permission,
    };

    await expect(
      readableDocuments(fakeDb(), scope, viewer, [DOC], [{ ...owner, readPermissionOnly: true }]),
    ).resolves.toEqual([]);
    await expect(readableDocuments(fakeDb(), scope, viewer, [DOC], [owner])).resolves.toHaveLength(
      1,
    );
  });
});
