import 'reflect-metadata';

// LedgerService takes a PeriodGuard, and the guard and the registry checks throw LedgerError (P7 unit F01, R-70 D).
// A file that loads period-guard before ledger.service must still get both classes. Dynamic imports keep the load
// order fixed: this file imports nothing from modules/ledger statically, and vitest gives each file its own modules.
import { describe, expect, it } from 'vitest';

describe('ledger module load order', () => {
  it('loads period-guard before ledger.service without a cycle error', async () => {
    const { PeriodGuard } = await import('./period-guard');
    const { LedgerError, LedgerService } = await import('./ledger.service');
    // Nest injects by this metadata: under the cycle it names no PeriodGuard (undefined, Object, or a load error).
    expect(Reflect.getMetadata('design:paramtypes', LedgerService)).toEqual([PeriodGuard]);
    const ledger = new LedgerService(new PeriodGuard());
    expect(ledger).toBeInstanceOf(LedgerService);
    expect(new LedgerError('period_not_set_up', 'x').getStatus()).toBe(422);
    // The first import transforms @bos/db and @bos/contracts from source, which takes long on a cold cache.
  }, 180_000);
});
