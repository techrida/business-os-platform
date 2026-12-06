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
    'alerts.discord_webhook',
    'alerts.bot_name',
    'alerts.muted_rules',
    'documents.scan_enabled',
    'documents.upload_budget_mb_per_day',
  ])('stores %s on the tenant default company', async (key) => {
    await expect(
      settingScope(
        q as unknown as Db,
        { tenantId: 't-1', organizationId: 'o-1' },
        key as SettingKey,
      ),
    ).resolves.toEqual({ tenantId: 't-1', organizationId: 'o-default' });
  });

  it('keeps tax.vat_rate on the request company', async () => {
    await expect(
      settingScope(q as unknown as Db, { tenantId: 't-1', organizationId: 'o-1' }, 'tax.vat_rate'),
    ).resolves.toEqual({ tenantId: 't-1', organizationId: 'o-1' });
    expect(q.execute).not.toHaveBeenCalled();
  });
});
