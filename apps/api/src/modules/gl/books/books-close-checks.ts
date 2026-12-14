import type { OnModuleInit } from '@nestjs/common';
import { Injectable } from '@nestjs/common';

import { CloseCheckRegistry } from '../periods/close-check.registry';
import { GlPosterService } from '../engine/gl-poster.service';
import { TieOutRegistry } from '../engine/tie-out.registry';

@Injectable()
export class BooksCloseChecks implements OnModuleInit {
  constructor(
    private readonly registry: CloseCheckRegistry,
    private readonly poster: GlPosterService,
    private readonly tieOuts: TieOutRegistry,
  ) {}

  onModuleInit(): void {
    throw new Error('not implemented');
  }
}
