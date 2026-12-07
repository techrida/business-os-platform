// The retention handler port (P7 unit H05): each People module that keeps private data registers one handler per
// data class with RetentionService.registerHandler from its onModuleInit.
import type { RetentionDataClass } from '@bos/contracts';

import type { DbTransaction, TxScope } from '../../platform/db/tx';

export type { RetentionDataClass } from '@bos/contracts';

/** One module's purge of one data class. Registered with RetentionService.registerHandler from the module's onModuleInit. */
export interface RetentionHandler {
  /** Unique, for example 'employees.file'. */
  key: string;
  dataClass: RetentionDataClass;
  /** Purges the rows or files whose clock started before `cutOff` (AD date). Returns how many; a second call returns 0. */
  purge(tx: DbTransaction, scope: TxScope, cutOff: string): Promise<number>;
}
