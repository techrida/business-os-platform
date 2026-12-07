// Test helpers of the retention tests (P7 unit H05): a fake handler and a settings write. Left out of the build
// (src/**/test/**).
import type { RetentionDataClass } from '@bos/contracts';
import { retentionSettingKey } from '@bos/contracts';

import type { Db } from '../../../platform/db/db.module';
import { withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { SettingsService } from '../../../platform/settings/settings.service';
import type { RetentionHandler } from '../retention.ports';

/** A handler that records each cut-off it was called with and reports `due` on its first call, 0 after. */
export class FakeHandler implements RetentionHandler {
  calls: string[] = [];

  constructor(
    readonly key: string,
    readonly dataClass: RetentionDataClass,
    private readonly due: number,
  ) {}

  purge(tx: DbTransaction, scope: TxScope, cutOff: string): Promise<number> {
    void [tx, scope];
    this.calls.push(cutOff);
    return Promise.resolve(this.calls.length === 1 ? this.due : 0);
  }
}

/** Saves a class's retention period (null clears it) as `userId`, through SettingsService. */
export async function setRetention(
  db: Db,
  scope: TxScope,
  userId: string,
  dataClass: RetentionDataClass,
  months: number | null,
): Promise<void> {
  await withTx(db, scope, { kind: 'user', id: userId, correlationId: 'test' }, async (tx) => {
    await new SettingsService(db).set(tx, retentionSettingKey(dataClass), months);
  });
}
