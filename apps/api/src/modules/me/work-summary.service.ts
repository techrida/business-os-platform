// The work summary (P7 unit H02): the registered "My work" tiles of the caller, in MY_WORK_TILE_KEYS order. A tile
// that fails is logged and left out, so one broken tile never blanks the page. H10 adds the manager's "My team"
// block: who of the direct reports is away today (from registered away sources) and how many approvals wait.
import type { MyTeamDto } from '@bos/contracts';
import { employees, scoped } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { ForbiddenException, Inject, Injectable, Logger } from '@nestjs/common';
import { inArray } from 'drizzle-orm';

import type { Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, requestTx, withTx } from '../../platform/db/tx';
import { ApprovalsService } from '../approvals/requests.service';
import { displayNameOf } from '../employees/employees.rules';
import { ReportingLineService } from '../employees/structure/reporting-line.service';
import {
  MY_WORK_TILE_KEYS,
  type MyTeamAwaySource,
  type MyWorkProvider,
  type MyWorkTile,
  type MyWorkTileKey,
} from './work-summary.ports';

@Injectable()
export class WorkSummaryService {
  private readonly logger = new Logger(WorkSummaryService.name);
  private readonly providers = new Map<MyWorkTileKey, MyWorkProvider>();
  private readonly awaySources = new Map<string, MyTeamAwaySource>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly line: ReportingLineService,
    private readonly approvals: ApprovalsService,
  ) {}

  /** Throws on a duplicate key, so a module registers its provider once, when it starts. */
  registerProvider(provider: MyWorkProvider): void {
    if (this.providers.has(provider.key))
      throw new Error(`work summary tile already registered: ${provider.key}`);
    this.providers.set(provider.key, provider);
  }

  /** Throws on a duplicate key, like registerProvider. */
  registerAwaySource(source: MyTeamAwaySource): void {
    if (this.awaySources.has(source.key))
      throw new Error(`team away source already registered: ${source.key}`);
    this.awaySources.set(source.key, source);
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

  /** The "My team" block, or null when the caller has no employee record or no direct report today. */
  teamFor(_principal: Principal, employeeId: string | null): Promise<MyTeamDto | null> {
    throw new Error('not implemented');
  }
}
