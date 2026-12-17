import type { ReportTileValue } from '@bos/contracts';
import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction } from '../../platform/db/db.module';

export interface ReportTile {
  key: string;
  label: string;
  reportKey: string;
  order: number;
  /** An empty value list hides a tile outside the caller's reach. */
  value(tx: DbTransaction, principal: Principal): Promise<ReportTileValue[]>;
}
