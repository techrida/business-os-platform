// The "My work" tile registry (P7 unit H02; ledger api.md section 6): each People unit registers one provider per
// tile key, and the work summary asks them in MY_WORK_TILE_KEYS order. H10 adds the "Away today" source registry.
import type { MyWorkTileKey } from '@bos/contracts';
import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';

export { MY_WORK_TILE_KEYS, type MyWorkTileKey } from '@bos/contracts';
export interface MyWorkTile {
  key: MyWorkTileKey;
  title: string;
  headline: string | null;
  lines: string[];
  links: { label: string; href: string }[];
}
export interface MyWorkProvider {
  key: MyWorkTileKey;
  summaryFor(principal: Principal, employeeId: string | null): Promise<MyWorkTile | null>;
}

/** Names of the viewer's direct reports who are away on `day`, with a short label ("On leave"). Registered by H12, H20. */
export interface MyTeamAwaySource {
  key: string;
  awayOn(
    tx: DbTransaction,
    scope: TxScope,
    employeeIds: readonly string[],
    day: string,
  ): Promise<{ employeeId: string; label: string }[]>;
}
