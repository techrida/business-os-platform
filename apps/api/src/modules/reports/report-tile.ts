// One executive tile of the Reports page (US-132, unit C05): a registry entry whose figures are read for the caller.
import type { ReportTileValue } from '@bos/contracts';

import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction } from '../../platform/db/db.module';

export interface ReportTile {
  key: string;
  label: string;
  reportKey: string;
  order: number;
  /** The tile's figures for this caller. An empty list hides the tile (the caller's reach is too narrow for it). */
  value(tx: DbTransaction, principal: Principal): Promise<ReportTileValue[]>;
}
