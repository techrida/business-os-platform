'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';

import { Button } from '@/components/ui/button';

import type { InboxChip } from './inbox-summary';
import styles from './inbox.module.css';

/** `All <total>` and one button per chip above the Inbox list; a click sets the `documentType` URL params. */
export function InboxTypeChips({
  chips,
  total,
  selected,
}: {
  chips: readonly InboxChip[];
  total: number;
  selected: readonly string[];
}): React.JSX.Element {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  function go(types: readonly string[]) {
    const next = new URLSearchParams(searchParams?.toString() ?? '');
    next.delete('documentType');
    next.delete('page');
    next.delete('decided');
    for (const type of types) next.append('documentType', type);
    const qs = next.toString();
    router.push(qs === '' ? pathname : `${pathname}?${qs}`, { scroll: false });
  }

  const pressed = (types: readonly string[]) =>
    types.length === selected.length &&
    types.every((type) => selected.includes(type)) &&
    selected.every((type) => types.includes(type));

  return (
    <div className={styles.chips} role="group" aria-label="Request types">
      <Button
        size="small"
        variant={selected.length === 0 ? 'primary' : 'secondary'}
        aria-pressed={selected.length === 0}
        onClick={() => go([])}
      >
        All {total}
      </Button>
      {chips.map((chip) => (
        <Button
          key={chip.chip}
          size="small"
          variant={pressed(chip.documentTypes) ? 'primary' : 'secondary'}
          aria-pressed={pressed(chip.documentTypes)}
          onClick={() => go(chip.documentTypes)}
        >
          {chip.chip} {chip.count}
        </Button>
      ))}
    </div>
  );
}
