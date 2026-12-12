// The executive tiles above the Reports groups (unit C05).
import { NumberTile } from '@/components/charts/number-tile';

import type { TileCard } from '../_lib/tiles';
import styles from './executive-tiles.module.css';

export function ExecutiveTiles({
  cards,
}: {
  cards: readonly TileCard[];
}): React.JSX.Element | null {
  if (cards.length === 0) return null;
  return (
    <section aria-label="Key figures" className={styles.tiles}>
      {cards.map((card) => (
        <NumberTile
          key={card.key}
          label={card.label}
          values={card.values}
          {...(card.href === undefined ? {} : { href: card.href })}
        />
      ))}
    </section>
  );
}
