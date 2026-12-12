import type { ReportTileDto, ReportTileValue, ReportListItem } from '@bos/contracts';
export interface TileCard {
  key: string;
  label: string;
  values: ReportTileValue[];
  href: string | undefined;
}
export function tileCards(
  tiles: readonly ReportTileDto[],
  items: readonly ReportListItem[],
): TileCard[] {
  return tiles.map((tile) => {
    const item = items.find((i) => i.key === tile.reportKey);
    return {
      key: tile.key,
      label: tile.label,
      values: tile.values,
      href: item === undefined ? undefined : (item.href ?? `/reports/${item.key}`),
    };
  });
}
