// The "My work" tile registry (P7 unit H02; ledger api.md section 6): each People unit registers one provider per
// tile key, and the work summary asks them in MY_WORK_TILE_KEYS order.
import type { MyWorkTileKey } from '@bos/contracts';
import type { Principal } from '../../platform/authz/principal';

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
