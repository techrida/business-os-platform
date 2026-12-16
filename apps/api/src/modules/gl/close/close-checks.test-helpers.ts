import type { PeriodCloseItemKey } from '@bos/contracts';
import { PERIOD_CLOSE_ITEM_KEYS } from '@bos/contracts';

import type { CloseCheckRegistry } from '../periods/close-check.registry';

/** Registers a check answering { ok: true, blockers: 0, detail: 'Stub check passes' } for every key not in `except`. */
export function registerPassingChecks(
  registry: CloseCheckRegistry,
  except: readonly PeriodCloseItemKey[],
): void {
  const skipped = new Set<PeriodCloseItemKey>(except);
  for (const key of PERIOD_CLOSE_ITEM_KEYS) {
    if (skipped.has(key)) continue;
    registry.register({
      key,
      run: () => Promise.resolve({ ok: true, blockers: 0, detail: 'Stub check passes' }),
    });
  }
}
