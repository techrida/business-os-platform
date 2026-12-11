import type { ReportTileDto, ReportTileValue, ReportListItem } from '@bos/contracts';
export interface TileCard { key: string; label: string; values: ReportTileValue[]; href: string | undefined }
export function tileCards(_tiles: readonly ReportTileDto[], _items: readonly ReportListItem[]): TileCard[] { throw new Error('not implemented'); }
