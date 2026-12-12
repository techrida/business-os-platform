// The executive tiles as cards on the Reports page (unit C05): the tile's label, figures and the page it opens.
import type { ReportListItem, ReportTileDto, ReportTileValue } from '@bos/contracts';

export interface TileCard {
  key: string;
  label: string;
  values: ReportTileValue[];
  href: string | undefined;
}

/** Keep the API's tile order; a tile links to its report page or to a linked page, and not at all when unlisted. */
export function tileCards(
  tiles: readonly ReportTileDto[],
  items: readonly ReportListItem[],
): TileCard[] {
  return tiles.map((tile) => {
    const item = items.find((entry) => entry.key === tile.reportKey);
    return {
      key: tile.key,
      label: tile.label,
      values: tile.values,
      href: item === undefined ? undefined : (item.href ?? `/reports/${item.key}`),
    };
  });
}
