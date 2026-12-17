import { NumberTile } from '@/components/charts/number-tile';
import type { TileCard } from '../_lib/tiles';
import styles from './executive-tiles.module.css';

export function ExecutiveTiles({ cards }: { cards: readonly TileCard[] }) {
  if (cards.length === 0) return null;
  return (
    <section aria-label="Key figures" className={styles.tiles}>
      {cards.map((c) => (
        <NumberTile
          key={c.key}
          label={c.label}
          values={c.values}
          {...(c.href === undefined ? {} : { href: c.href })}
        />
      ))}
    </section>
  );
}
