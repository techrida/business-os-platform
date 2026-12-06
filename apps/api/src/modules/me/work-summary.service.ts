// The work summary (P7 unit H02): the registered "My work" tiles of the caller, in MY_WORK_TILE_KEYS order. A tile
// that fails is logged and left out, so one broken tile never blanks the page.
import { Injectable, Logger } from '@nestjs/common';

import type { Principal } from '../../platform/authz/principal';
import {
  MY_WORK_TILE_KEYS,
  type MyWorkProvider,
  type MyWorkTile,
  type MyWorkTileKey,
} from './work-summary.ports';

@Injectable()
export class WorkSummaryService {
  private readonly logger = new Logger(WorkSummaryService.name);
  private readonly providers = new Map<MyWorkTileKey, MyWorkProvider>();

  /** Throws on a duplicate key, so a module registers its provider once, when it starts. */
  registerProvider(provider: MyWorkProvider): void {
    if (this.providers.has(provider.key))
      throw new Error(`work summary tile already registered: ${provider.key}`);
    this.providers.set(provider.key, provider);
  }

  async tilesFor(principal: Principal, employeeId: string | null): Promise<MyWorkTile[]> {
    const tiles: MyWorkTile[] = [];
    for (const key of MY_WORK_TILE_KEYS) {
      const provider = this.providers.get(key);
      if (provider === undefined) continue;
      try {
        const tile = await provider.summaryFor(principal, employeeId);
        if (tile !== null) tiles.push({ ...tile, lines: tile.lines.slice(0, 3) });
      } catch {
        this.logger.warn(`work summary tile ${key} failed`);
      }
    }
    return tiles;
  }
}
