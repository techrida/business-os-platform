import type { World } from '../../loaders/test/harness';

export type BooksWorld = World;

export interface BooksHarness {
  bootBooks(w: BooksWorld): Promise<void>;
  setBooks(w: BooksWorld, patch: Record<string, unknown>): Promise<void>;
  runOnce(w: BooksWorld, kind?: 'rebuild' | 'go_live'): Promise<void>;
  generationTotals(w: BooksWorld, generation: number): Promise<unknown[]>;
  journalsPerEvent(w: BooksWorld, generation: number): Promise<Map<string, number>>;
  failAfter(count: number): void;
  appClient(w: BooksWorld): Promise<unknown>;
}

export async function bootBooks(w: BooksWorld): Promise<void> {
  throw new Error('not implemented');
}

export async function setBooks(w: BooksWorld, patch: Record<string, unknown>): Promise<void> {
  throw new Error('not implemented');
}

export async function runOnce(w: BooksWorld, kind?: 'rebuild' | 'go_live'): Promise<void> {
  throw new Error('not implemented');
}

export async function generationTotals(w: BooksWorld, generation: number): Promise<unknown[]> {
  throw new Error('not implemented');
}

export async function journalsPerEvent(w: BooksWorld, generation: number): Promise<Map<string, number>> {
  throw new Error('not implemented');
}

export function failAfter(count: number): void {
  throw new Error('not implemented');
}

export async function appClient(w: BooksWorld): Promise<unknown> {
  throw new Error('not implemented');
}
