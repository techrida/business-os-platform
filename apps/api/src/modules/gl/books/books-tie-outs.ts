import type { OnModuleInit } from '@nestjs/common';
import { Injectable } from '@nestjs/common';

import { GlPosterService } from '../engine/gl-poster.service';
import { PostingGateRegistry } from '../engine/posting-gate.registry';
import { TieOutRegistry, type TieOutCheck } from '../engine/tie-out.registry';

export const BOOKS_TIE_OUT_LABELS = {
  T1: 'Coverage',
  T10: 'Document status',
  T12: 'Hygiene',
} as const;

@Injectable()
export class BooksTieOuts implements OnModuleInit {
  constructor(
    private readonly registry: TieOutRegistry,
    private readonly poster: GlPosterService,
    private readonly gates: PostingGateRegistry,
  ) {}

  onModuleInit(): void {
    throw new Error('not implemented');
  }

  checks(): TieOutCheck[] {
    throw new Error('not implemented');
  }
}
