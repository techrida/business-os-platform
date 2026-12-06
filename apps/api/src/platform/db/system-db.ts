import type { Db } from './db.module';

/** The read-only pool that connects as `bos_system` and skips row-level security. Only SYSTEM_DB_IMPORTERS may import it. */
export const SYSTEM_DB = Symbol('SYSTEM_DB');
/** Read-only by type as well as by database grant. */
export type SystemDb = Pick<Db, 'select'>;
/** The raw pool behind SYSTEM_DB. Only db.module.ts uses it. */
export const SYSTEM_POOL = Symbol('SYSTEM_POOL');
