import type { InboxSummary } from '@bos/contracts';

import type { InboxTypeEntry } from '@/lib/registry/types';

import { documentTypeLabel } from './inbox-params';

export interface InboxSummaryCard {
  key: string;
  label: string;
  value: number;
  icon: 'inbox' | 'file-text';
}

/** At most this many document types get a card of their own. */
const TYPE_CARDS = 3;

export function inboxSummaryCards(
  buckets: readonly { documentType: string; count: number }[],
): InboxSummaryCard[] {
  if (buckets.length === 0) return [];
  const byType = new Map<string, number>();
  let total = 0;
  for (const { documentType, count } of buckets) {
    byType.set(documentType, (byType.get(documentType) ?? 0) + count);
    total += count;
  }
  const types =
    byType.size < 2
      ? []
      : [...byType.entries()]
          .map(([type, value]) => ({ type, label: documentTypeLabel(type), value }))
          .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label))
          .slice(0, TYPE_CARDS);
  return [
    { key: 'waiting', label: 'Waiting for you', value: total, icon: 'inbox' },
    ...types.map(({ type, label, value }) => ({
      key: `type:${type}`,
      label,
      value,
      icon: 'file-text' as const,
    })),
  ];
}

export interface InboxChip {
  /** Chip label, for example `Purchases`. */
  chip: string;
  count: number;
  /** The document types the chip stands for; clicking sets the URL param `documentType` to these. */
  documentTypes: string[];
}

/**
 * One chip per chip label of `types`, in registry order, counting every bucket of `summary`. A type the registry does
 * not name gets a chip of its own labelled with the raw key, after the registry chips. Chips that count 0 are left out.
 */
export function inboxChips(summary: InboxSummary, types: readonly InboxTypeEntry[]): InboxChip[] {
  const byType = new Map<string, number>();
  for (const { documentType, count } of summary) {
    byType.set(documentType, (byType.get(documentType) ?? 0) + count);
  }
  const chips: InboxChip[] = [];
  for (const entry of types) {
    let chip = chips.find((c) => c.chip === entry.chip);
    if (chip === undefined) {
      chip = { chip: entry.chip, count: 0, documentTypes: [] };
      chips.push(chip);
    }
    chip.documentTypes.push(entry.documentType);
    chip.count += byType.get(entry.documentType) ?? 0;
  }
  const named = new Set(types.map((entry) => entry.documentType));
  for (const [documentType, count] of [...byType.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (!named.has(documentType))
      chips.push({ chip: documentType, count, documentTypes: [documentType] });
  }
  return chips.filter((chip) => chip.count !== 0);
}
