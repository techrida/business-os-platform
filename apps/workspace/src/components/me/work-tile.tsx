import type { MyWorkTileDto } from '@bos/contracts';

import { LinkButton } from '@/components/ui/button';
import { Card } from '@/components/ui/card';

import styles from './me.module.css';

/** One card of "My work": what one area says about the person today, with links into it. */
export function WorkTile({ tile }: { tile: MyWorkTileDto }): React.JSX.Element {
  const id = `tile-${tile.key}`;
  return (
    <Card as="section" aria-labelledby={id} className={styles.tile}>
      <h2 id={id}>{tile.title}</h2>
      {tile.headline !== null ? <p className={styles.headline}>{tile.headline}</p> : null}
      {tile.lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
      {tile.links.length > 0 ? (
        <div className={styles.links}>
          {tile.links.map((link) => (
            <LinkButton key={link.href} variant="secondary" size="small" href={link.href}>
              {link.label}
            </LinkButton>
          ))}
        </div>
      ) : null}
    </Card>
  );
}
