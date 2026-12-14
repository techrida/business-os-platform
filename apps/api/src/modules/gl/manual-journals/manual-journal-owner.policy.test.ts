import { describe, expect, it, vi } from 'vitest';

import type { TxScope } from '../../../platform/db/tx';
import {
  MANUAL_JOURNAL_OWNER_TYPE,
  ManualJournalDocumentOwnerPolicy,
  type ManualJournalOwnerHead,
} from './manual-journal-owner.policy';

const scope: TxScope = {
  tenantId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  organizationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
};

describe('ManualJournalDocumentOwnerPolicy', () => {
  it('takes files only while the journal is a draft and names the read and upload keys', async () => {
    let head: ManualJournalOwnerHead | undefined = {
      ...scope,
      preparedBy: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      status: 'draft',
    };
    const load = vi.fn(() => Promise.resolve(head));
    const policy = new ManualJournalDocumentOwnerPolicy(load);

    expect(policy.ownerType).toBe(MANUAL_JOURNAL_OWNER_TYPE);
    expect(policy.uploadPermission).toBe('gl.journal.prepare');
    expect(policy.readPermission).toBe('gl.journal.read');
    await expect(policy.canAttach(scope, 'journal')).resolves.toBe(true);
    for (const status of ['pending_approval', 'posted', 'rejected'] as const) {
      if (head === undefined) throw new Error('test setup lost the journal');
      head = { ...head, status };
      await expect(policy.canAttach(scope, 'journal')).resolves.toBe(false);
    }
    head = undefined;
    await expect(policy.canAttach(scope, 'missing')).resolves.toBe(false);
    await expect(policy.resource(scope, 'missing')).resolves.toBeNull();
    head = {
      ...scope,
      preparedBy: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      status: 'draft',
    };
    await expect(policy.resource(scope, 'journal')).resolves.toEqual({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      ownerUserId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      customerPartyId: null,
      sodUserIds: [],
    });
  });
});
