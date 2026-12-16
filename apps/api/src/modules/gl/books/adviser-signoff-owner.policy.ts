import type { Permission } from '@bos/contracts';
import type { ResourceRef } from '../../../platform/authz/can';
import type { TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';

export const ADVISER_SIGNOFF_OWNER_TYPE = 'adviser_signoff';

export class AdviserSignoffDocumentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = ADVISER_SIGNOFF_OWNER_TYPE;
  readonly uploadPermission: Permission = 'gl.books.manage';
  readonly readPermission: Permission = 'gl.account.read';
  readonly allowedMime = ['application/pdf', 'image/png', 'image/jpeg'] as const;

  resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    return Promise.resolve(
      ownerId === scope.organizationId
        ? { tenantId: scope.tenantId, organizationId: scope.organizationId, sodUserIds: [] }
        : null,
    );
  }
}
