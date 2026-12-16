import type { TaxReturnStatus } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import type { TxScope } from '../../../platform/db/tx';
import {
  TaxPaymentDocumentOwnerPolicy,
  TaxReturnDocumentOwnerPolicy,
  type TaxReturnHeadLoader,
} from './tax-return-owner.policy';

const scope: TxScope = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  organizationId: '00000000-0000-4000-8000-000000000002',
};

function loaderWith(statuses: Record<string, TaxReturnStatus | undefined>): TaxReturnHeadLoader {
  return (_scope, id) => {
    const status = statuses[id];
    return Promise.resolve(
      status === undefined
        ? undefined
        : { status, tenantId: scope.tenantId, organizationId: scope.organizationId },
    );
  };
}

describe('O1 a filing proof attaches only to a draft or prepared return', () => {
  it('allows attach on draft and prepared, refuses filed and absent, and exposes its permissions', async () => {
    const policy = new TaxReturnDocumentOwnerPolicy(
      loaderWith({ draft: 'draft', prepared: 'prepared', filed: 'filed' }),
    );
    expect(await policy.canAttach(scope, 'draft')).toBe(true);
    expect(await policy.canAttach(scope, 'prepared')).toBe(true);
    expect(await policy.canAttach(scope, 'filed')).toBe(false);
    expect(await policy.canAttach(scope, 'missing')).toBe(false);
    expect(await policy.resource(scope, 'missing')).toBeNull();
    expect(await policy.resource(scope, 'draft')).toEqual({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      sodUserIds: [],
    });
    expect(policy.uploadPermission).toBe('tax.return.file');
    expect(await policy.allowsSystemActor()).toBe(false);
  });
});

describe('O2 a payment proof belongs to the acting entity', () => {
  it('returns a ref for the acting entity and null for another owner id', async () => {
    const policy = new TaxPaymentDocumentOwnerPolicy();
    expect(await policy.resource(scope, scope.organizationId)).toEqual({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      sodUserIds: [],
    });
    expect(await policy.resource(scope, '00000000-0000-4000-8000-000000000099')).toBeNull();
  });
});
