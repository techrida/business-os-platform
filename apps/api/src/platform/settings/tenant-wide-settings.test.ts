import type { SettingKey } from '@bos/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '../db/db.module';
import { settingScope } from './tenant-wide-settings';

describe('settingScope', () => {
  let q: { execute: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    q = { execute: vi.fn().mockResolvedValue({ rows: [{ id: 'o-default' }] }) };
  });

  it.each([
    'approvals.enforce_same_person_block',
    'alerts.discord_webhook',
    'alerts.bot_name',
    'alerts.muted_rules',
    'documents.scan_enabled',
  ])('stores %s on the tenant default company', async (key) => {
    await expect(
      settingScope(
        q as unknown as Db,
        { tenantId: 't-1', organizationId: 'o-1' },
        key as SettingKey,
      ),
    ).resolves.toEqual({ tenantId: 't-1', organizationId: 'o-default' });
  });

  it('refuses a tenant-wide key when no default company is visible (row-level security, X-T06)', async () => {
    // Under the tenant policy on app.organizations a lookup without the right tenant set finds nothing. Falling back
    // to the request's own company would let a subsidiary pass every "main company only" check.
    q.execute.mockResolvedValue({ rows: [] });
    await expect(
      settingScope(
        q as unknown as Db,
        { tenantId: 't-1', organizationId: 'o-sub' },
        'alerts.bot_name',
      ),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'forbidden', reason: 'no_permission' },
    });
  });

  it('keeps tax.vat_rate on the request company', async () => {
    await expect(
      settingScope(q as unknown as Db, { tenantId: 't-1', organizationId: 'o-1' }, 'tax.vat_rate'),
    ).resolves.toEqual({ tenantId: 't-1', organizationId: 'o-1' });
    expect(q.execute).not.toHaveBeenCalled();
  });

  it('keeps the document upload budget on the request company', async () => {
    const scope = { tenantId: 't-1', organizationId: 'o-1' };
    await expect(
      settingScope(q as unknown as Db, scope, 'documents.upload_budget_mb_per_day'),
    ).resolves.toEqual(scope);
    expect(q.execute).not.toHaveBeenCalled();
  });
});
