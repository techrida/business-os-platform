// The work summary (P7 unit H02): the registered "My work" tiles of the caller, in MY_WORK_TILE_KEYS order. A tile
// that fails is logged and left out, so one broken tile never blanks the page.
import { Injectable } from '@nestjs/common';

import type { Principal } from '../../platform/authz/principal';
import type { MyWorkProvider, MyWorkTile } from './work-summary.ports';

@Injectable()
export class WorkSummaryService {
  /** Throws on a duplicate key, so a module registers its provider once, when it starts. */
  registerProvider(provider: MyWorkProvider): void {
    throw new Error('not implemented');
  }

  tilesFor(principal: Principal, employeeId: string | null): Promise<MyWorkTile[]> {
    throw new Error('not implemented');
  }
}
